import { Prisma } from '@vibecore/database';
import type { DatabaseClient } from '@vibecore/database';

export interface RecoveryBinding {
  reservationId: string;
  actorId: string;
  organizationId: string;
  connectionId: string;
  projectId: string;
  fullName: string;
  repositoryId: number;
  installationId: number;
  permission: 'read' | 'write';
}
export interface RecoveryRequest {
  reservationId: string;
  actorId: string;
  organizationId: string;
  repositoryUrl: string;
  branch?: string;
}

const denied = () => Object.assign(new Error(), { statusCode: 403, code: 'GITHUB_REQUEST_FORBIDDEN' });

function candidates(input: RecoveryRequest, lock: boolean) {
  return Prisma.sql`SELECT g."reservationId"::text,g."actorId",g."organizationId",g."connectionId",
    g."reservedProjectId" AS "projectId",g."repositoryId"::float8 AS "repositoryId",
    g."installationId"::float8 AS "installationId",g."fullName",g.permission ${lock ? Prisma.sql`,g."projectId" IS NOT NULL AS active` : Prisma.empty}
    FROM "GitHubPrivateImport" g JOIN "Project" p ON p.id=g."reservedProjectId"
    JOIN "ProjectIdeState" s ON s."projectId"=p.id
    JOIN "OrganizationMember" m ON m."userId"=g."actorId" AND m."organizationId"=g."organizationId"
    JOIN "UserConnection" c ON c.id=g."connectionId" AND c."userId"=g."actorId"
    JOIN "GitHubGitEnrollment" e ON e."connectionId"=c.id AND e."actorId"=g."actorId"
      AND e."organizationId"=g."organizationId" AND e."repositoryId"=g."repositoryId"
      AND e."fullName"=g."fullName" AND e."installationId"=g."installationId"
    WHERE g."reservationId"=${input.reservationId}::uuid AND g."actorId"=${input.actorId} AND g."organizationId"=${input.organizationId}
      AND c.provider='github' AND c.status='active' AND c."revokedAt" IS NULL
      AND e."revokedAt" IS NULL AND (e.permission='write' OR g.permission='read')
      AND g."claimedAt" IS NOT NULL AND g."revokedAt" IS NULL AND g."expiresAt">CURRENT_TIMESTAMP
      AND p."organizationId"=g."organizationId" AND p."sourceType"='github-private' AND p."deletedAt" IS NULL
      AND p."gitRepositoryUrl"=('https://github.com/'||g."fullName"||'.git') AND p."gitRepositoryUrl"=${input.repositoryUrl}
      AND (${input.branch ?? null}::text IS NULL OR p."gitDefaultBranch"=${input.branch ?? null}::text)
      AND (g."projectId"=p.id OR (g."projectId" IS NULL AND s."updatedByUserId"=g."actorId"
        AND jsonb_typeof(s.state->'files'->'entries')='array'
        AND sha256(convert_to((s.state->'files'->'entries')::text,'UTF8'))=g."expectedEntriesHash"))
      ${lock ? Prisma.sql`FOR UPDATE OF g,p,s,m,c,e` : Prisma.empty}`;
}

/*
 * A missing published project is the only condition that may proceed to clone.
 * A published but ambiguous import must never fall through to project creation.
 */
export async function recoverPrivateImport(
  prisma: DatabaseClient,
  input: RecoveryRequest,
  authorize: (binding: RecoveryBinding) => Promise<void>,
  ipAddress?: string,
) {
  const existing = await prisma.$queryRaw<{ id: string }[]>`SELECT p.id FROM "GitHubPrivateImport" g
    JOIN "Project" p ON p.id=g."reservedProjectId" WHERE g."reservationId"=${input.reservationId}::uuid`;

  if (!existing.length) {
    return undefined;
  }

  const [scope] = await prisma.$queryRaw<RecoveryBinding[]>(candidates(input, false));

  if (!scope || !/^[a-z0-9-]+\/[a-z0-9_][a-z0-9_.-]*$/i.test(scope.fullName)) {
    throw denied();
  }

  await authorize(scope);

  return prisma.$transaction(async (tx) => {
    const [fresh] = await tx.$queryRaw<(RecoveryBinding & { active: boolean })[]>(candidates(input, true));

    if (
      !fresh ||
      fresh.projectId !== scope.projectId ||
      fresh.installationId !== scope.installationId ||
      fresh.repositoryId !== scope.repositoryId ||
      fresh.connectionId !== scope.connectionId ||
      fresh.permission !== scope.permission ||
      fresh.fullName !== scope.fullName
    ) {
      throw denied();
    }

    const key = { projectId: fresh.projectId, userConnectionId: fresh.connectionId };

    const [link] = await tx.$queryRaw<{ unlinkedAt: Date | null }[]>`SELECT "unlinkedAt" FROM "ProjectConnectionLink"
      WHERE "projectId"=${key.projectId} AND "userConnectionId"=${key.userConnectionId} FOR UPDATE`;

    if (link?.unlinkedAt || (fresh.active && !link)) {
      throw denied();
    }

    if (!fresh.active) {
      if (!link) {
        await tx.projectConnectionLink.create({ data: { ...key, linkedByUserId: input.actorId } });
      }

      await tx.$executeRaw`UPDATE "GitHubPrivateImport" SET "projectId"=${fresh.projectId},
        "workspaceId"=(SELECT w.id FROM "Workspace" w WHERE w."projectId"=${fresh.projectId}
          AND w.environment='development' AND COALESCE(w."gitRepositoryUrl",${input.repositoryUrl})=${input.repositoryUrl}
          AND w.id=(SELECT id FROM "Workspace" WHERE "projectId"=${fresh.projectId} ORDER BY "createdAt",id LIMIT 1))
        WHERE "reservationId"=${input.reservationId}::uuid AND "projectId" IS NULL`;

      const metadata = { repositoryUrl: input.repositoryUrl };
      await tx.usageEvent.create({
        data: { organizationId: input.organizationId, userId: input.actorId, type: 'projects.count', quantity: 1 },
      });
      await tx.projectActivity.create({
        data: { projectId: fresh.projectId, actorUserId: input.actorId, action: 'project.import_github', metadata },
      });
      await tx.auditLog.create({
        data: {
          organizationId: input.organizationId,
          actorUserId: input.actorId,
          action: 'project.import_github',
          resourceType: 'project',
          resourceId: fresh.projectId,
          metadata,
          ipAddress,
        },
      });
    }

    return fresh.projectId;
  });
}

export async function privatePushWorkspace(
  prisma: DatabaseClient,
  actorId: string,
  organizationId: string,
  projectId: string,
  requested: string | undefined,
  confirm: (scope: RecoveryBinding) => Promise<void>,
) {
  const candidate = (
    lock: boolean,
  ) => Prisma.sql`SELECT w.id AS "workspaceId",g."workspaceId" AS "boundId",g."reservationId"::text,
    g."actorId",g."organizationId",g."connectionId",g."projectId",g."fullName",g."repositoryId"::float8 AS "repositoryId",
    g."installationId"::float8 AS "installationId",g.permission FROM "GitHubPrivateImport" g
    JOIN "Project" p ON p.id=g."projectId" AND p."organizationId"=g."organizationId" AND p."deletedAt" IS NULL
    JOIN "Workspace" w ON w."projectId"=p.id AND (g."workspaceId" IS NULL OR w.id=g."workspaceId")
    JOIN "UserConnection" c ON c.id=g."connectionId" AND c."userId"=g."actorId" AND c.provider='github'
    JOIN "ProjectConnectionLink" l ON l."projectId"=p.id AND l."userConnectionId"=c.id AND l."unlinkedAt" IS NULL
    JOIN "GitHubGitEnrollment" e ON e."actorId"=g."actorId" AND e."organizationId"=g."organizationId"
      AND e."connectionId"=c.id AND e."installationId"=g."installationId" AND e."repositoryId"=g."repositoryId"
      AND e."fullName"=g."fullName" AND e.permission='write' AND e."revokedAt" IS NULL
    WHERE g."projectId"=${projectId} AND g."actorId"=${actorId} AND g."organizationId"=${organizationId}
    AND g.permission='write' AND g."revokedAt" IS NULL AND c.status='active' AND c."revokedAt" IS NULL
    AND w.environment='development' AND w.id=(SELECT id FROM "Workspace" WHERE "projectId"=p.id ORDER BY "createdAt",id LIMIT 1)
    AND (p."gitRepositoryUrl"='https://github.com/'||g."fullName"||'.git') AND COALESCE(w."gitRepositoryUrl",p."gitRepositoryUrl")=p."gitRepositoryUrl"
    AND (${requested ?? null}::text IS NULL OR w.id=${requested ?? null}::text) ${lock ? Prisma.sql`FOR UPDATE OF g,w,p,e,c,l` : Prisma.empty}`;
  type Bound = RecoveryBinding & { workspaceId: string; boundId: string | null };

  const [bound] = await prisma.$queryRaw<Bound[]>(candidate(false));

  if (!bound) {
    throw denied();
  }

  const { workspaceId, boundId, ...scope } = bound;
  await confirm(scope);

  if (boundId === workspaceId) {
    return workspaceId;
  }

  return prisma.$transaction(async (tx) => {
    const [fresh] = await tx.$queryRaw<Bound[]>(candidate(true));

    if (
      !fresh ||
      fresh.workspaceId !== workspaceId ||
      fresh.reservationId !== scope.reservationId ||
      fresh.connectionId !== scope.connectionId ||
      fresh.repositoryId !== scope.repositoryId ||
      fresh.installationId !== scope.installationId ||
      fresh.fullName !== scope.fullName
    ) {
      throw denied();
    }

    if (!fresh.boundId) {
      await tx.$executeRaw`UPDATE "GitHubPrivateImport" SET "workspaceId"=${workspaceId} WHERE "reservationId"=${scope.reservationId}::uuid AND "workspaceId" IS NULL`;
    }

    return workspaceId;
  });
}

/*
 * Verify the clone receipt against the write-once reservation before writing
 * the returned files under a project ID. The supervisor owns the clone and must
 * record its expected manifest before replying to importReserved.
 */
export async function verifyPrivateImport(
  prisma: DatabaseClient,
  input: RecoveryRequest,
  projectId: string,
  entries: unknown,
) {
  const [valid] = await prisma.$queryRaw<
    { id: string }[]
  >`SELECT g."reservedProjectId" AS id FROM "GitHubPrivateImport" g
    JOIN "GitHubGitEnrollment" e ON e."organizationId"=g."organizationId" AND e."actorId"=g."actorId"
      AND e."connectionId"=g."connectionId" AND e."repositoryId"=g."repositoryId" AND e."installationId"=g."installationId"
      AND e."fullName"=g."fullName" AND (e.permission='write' OR g.permission='read') AND e."revokedAt" IS NULL
    JOIN "UserConnection" c ON c.id=g."connectionId" AND c."userId"=g."actorId" AND c.provider='github'
    WHERE g."reservationId"=${input.reservationId}::uuid AND g."actorId"=${input.actorId} AND g."organizationId"=${input.organizationId}
      AND g."reservedProjectId"=${projectId} AND g."projectId" IS NULL AND g."revokedAt" IS NULL
      AND g."claimedAt" IS NOT NULL AND g."expiresAt">CURRENT_TIMESTAMP AND c."revokedAt" IS NULL AND c.status='active'
      AND ('https://github.com/'||g."fullName"||'.git')=${input.repositoryUrl}
      AND g."expectedEntriesHash"=sha256(convert_to(${JSON.stringify(entries)}::jsonb::text,'UTF8'))
      AND NOT EXISTS(SELECT 1 FROM "Project" WHERE id=g."reservedProjectId")`;

  if (!valid) {
    throw denied();
  }
}
