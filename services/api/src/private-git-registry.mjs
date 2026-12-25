/*
 * db.query is parameterized PostgreSQL. Use a transaction-bound client when
 * publishing the Project, ProjectConnectionLink and activation together.
 */
import { randomUUID } from 'node:crypto';

const liveEnrollment = `EXISTS (SELECT 1 FROM "GitHubGitEnrollment" e
 WHERE e."organizationId"=g."organizationId" AND e."actorId"=g."actorId" AND e."connectionId"=g."connectionId"
 AND e."installationId"=g."installationId" AND e."repositoryId"=g."repositoryId" AND e."fullName"=g."fullName"
 AND (e.permission='write' OR g.permission='read') AND e."revokedAt" IS NULL)`;

const liveConnection = `EXISTS (SELECT 1 FROM "UserConnection" c
 WHERE c.id=g."connectionId" AND c."userId"=g."actorId" AND c.provider='github'
 AND c.status='active' AND c."revokedAt" IS NULL)
 AND EXISTS (SELECT 1 FROM "OrganizationMember" m WHERE m."userId"=g."actorId" AND m."organizationId"=g."organizationId") AND ${liveEnrollment}`;

function row(result) {
  const g = result.rows[0];

  if (!g) {
    return undefined;
  }

  return { ...g, installationId: Number(g.installationId), repositoryId: Number(g.repositoryId) };
}

export function privateRepositoryRegistry(db) {
  return {
    // grant is produced server-side after provider authorization, never from client JSON.
    async reserve(grant) {
      const reservationId = randomUUID(),
        projectId = randomUUID();
      const fields = [
        reservationId,
        projectId,
        grant.organizationId,
        grant.actorId,
        grant.connectionId,
        grant.installationId,
        grant.repositoryId,
        grant.fullName,
        grant.permission,
      ];
      const result = await db.query(
        `INSERT INTO "GitHubPrivateImport"
        ("reservationId","reservedProjectId","organizationId","actorId","connectionId","installationId","repositoryId","fullName","permission")
        SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9 FROM "UserConnection" c JOIN "OrganizationMember" m
        ON m."userId"=c."userId" AND m."organizationId"=$3 WHERE c.id=$5 AND c."userId"=$4
        AND c.provider='github' AND c.status='active' AND c."revokedAt" IS NULL
        AND EXISTS (SELECT 1 FROM "GitHubGitEnrollment" e WHERE e."organizationId"=$3 AND e."actorId"=$4
          AND e."connectionId"=$5 AND e."installationId"=$6 AND e."repositoryId"=$7 AND e."fullName"=$8
          AND (e.permission='write' OR $9='read') AND e."revokedAt" IS NULL) RETURNING *`,
        fields,
      );

      return row(result);
    },
    async claim(id, actorId, orgId) {
      return row(
        await db.query(
          `UPDATE "GitHubPrivateImport" g SET "claimedAt"=CURRENT_TIMESTAMP WHERE g."reservationId"=$1 AND g."claimedAt" IS NULL
        AND g."actorId"=$2 AND g."organizationId"=$3 AND g."projectId" IS NULL AND g."revokedAt" IS NULL
        AND g."expiresAt">CURRENT_TIMESTAMP AND ${liveConnection} RETURNING g.*`,
          [id, actorId, orgId],
        ),
      );
    },

    // Record the server's imported manifest before publication. The digest is write-once.
    async expectEntries(id, actorId, orgId, entries) {
      if (!Array.isArray(entries)) {
        return undefined;
      }

      return row(
        await db.query(
          `UPDATE "GitHubPrivateImport" g SET "expectedEntriesHash"=sha256(convert_to($4::jsonb::text,'UTF8'))
        WHERE g."reservationId"=$1 AND g."actorId"=$2 AND g."organizationId"=$3 AND g."claimedAt" IS NOT NULL
        AND g."projectId" IS NULL AND g."expectedEntriesHash" IS NULL AND g."revokedAt" IS NULL
        AND g."expiresAt">CURRENT_TIMESTAMP AND ${liveConnection} RETURNING g.*`,
          [id, actorId, orgId, JSON.stringify(entries)],
        ),
      );
    },
    async activate(id, actorId, orgId, projectId) {
      return row(
        await db.query(
          `UPDATE "GitHubPrivateImport" g SET "projectId"=p.id FROM "Project" p
        WHERE g."reservationId"=$1 AND g."actorId"=$2 AND g."organizationId"=$3 AND g."reservedProjectId"=$4
        AND EXISTS (SELECT 1 FROM "ProjectIdeState" s WHERE s."projectId"=p.id
          AND s."updatedByUserId"=$2 AND jsonb_typeof(s.state->'files'->'entries')='array'
          AND sha256(convert_to((s.state->'files'->'entries')::text,'UTF8'))=g."expectedEntriesHash")
        AND g."claimedAt" IS NOT NULL AND p.id=$4 AND p."organizationId"=$3 AND p."deletedAt" IS NULL AND p."gitRepositoryUrl"='https://github.com/'||g."fullName"||'.git'
        AND (g."projectId" IS NULL OR g."projectId"=p.id) AND g."revokedAt" IS NULL AND g."expiresAt">CURRENT_TIMESTAMP AND ${liveConnection}
        AND EXISTS (SELECT 1 FROM "ProjectConnectionLink" l WHERE l."projectId"=p.id AND l."userConnectionId"=g."connectionId" AND l."unlinkedAt" IS NULL)
        RETURNING g.*`,
          [id, actorId, orgId, projectId],
        ),
      );
    },
    async attachPrimary(projectId, workspaceId, actorId) {
      return row(
        await db.query(
          `UPDATE "GitHubPrivateImport" g SET "workspaceId"=w.id FROM "Workspace" w
        WHERE g."projectId"=$1 AND g."actorId"=$3 AND w.id=$2 AND w."projectId"=$1
        AND w.id=(SELECT id FROM "Workspace" WHERE "projectId"=$1 ORDER BY "createdAt",id LIMIT 1)
        AND (g."workspaceId" IS NULL OR g."workspaceId"=w.id) AND g."revokedAt" IS NULL AND ${liveConnection} RETURNING g.*`,
          [projectId, workspaceId, actorId],
        ),
      );
    },
    async binding(projectId, workspaceId, connectionId) {
      return row(
        await db.query(
          `SELECT g.* FROM "GitHubPrivateImport" g WHERE g."projectId"=$1 AND g."workspaceId"=$2
        AND g."connectionId"=$3 AND g."revokedAt" IS NULL AND ${liveConnection}
        AND EXISTS (SELECT 1 FROM "ProjectConnectionLink" l WHERE l."projectId"=$1 AND l."userConnectionId"=$3 AND l."unlinkedAt" IS NULL)`,
          [projectId, workspaceId, connectionId],
        ),
      );
    },
    async wireBinding(scope) {
      const {
        actorId,
        organizationId,
        projectId,
        workspaceId,
        connectionId,
        reservationId,
        installationId,
        repositoryId,
        op,
      } = scope;
      return row(
        await db.query(
          `SELECT g.* FROM "GitHubPrivateImport" g
        WHERE g."reservationId"=$1 AND g."actorId"=$2 AND g."organizationId"=$3 AND g."reservedProjectId"=$4
          AND g."connectionId"=$6 AND g."installationId"=$7 AND g."repositoryId"=$8
          AND g."revokedAt" IS NULL AND g."claimedAt" IS NOT NULL AND ${liveConnection}
          AND (($9='clone' AND g."projectId" IS NULL AND g."expiresAt">CURRENT_TIMESTAMP
            AND $5='import:'||g."reservationId"::text AND NOT EXISTS (SELECT 1 FROM "Project" WHERE id=$4))
          OR ($9='push' AND g."permission"='write' AND g."projectId"=$4 AND g."workspaceId"=$5
            AND EXISTS (SELECT 1 FROM "Project" p JOIN "Workspace" w ON w."projectId"=p.id
              JOIN "ProjectConnectionLink" l ON l."projectId"=p.id
              WHERE p.id=$4 AND w.id=$5 AND p."organizationId"=$3 AND p."deletedAt" IS NULL
                AND p."gitRepositoryUrl"='https://github.com/'||g."fullName"||'.git'
                AND COALESCE(w."gitRepositoryUrl",p."gitRepositoryUrl")=p."gitRepositoryUrl"
                AND w.environment='development' AND l."userConnectionId"=$6 AND l."unlinkedAt" IS NULL)))`,
          [
            reservationId,
            actorId,
            organizationId,
            projectId,
            workspaceId,
            connectionId,
            installationId,
            repositoryId,
            op,
          ],
        ),
      );
    },
    async classified(projectId) {
      const result = await db.query('SELECT 1 FROM "GitHubPrivateImport" WHERE "reservedProjectId"=$1', [projectId]);
      return result.rows.length === 1;
    },
    async revoke(id, actorId) {
      return row(
        await db.query(
          'UPDATE "GitHubPrivateImport" SET "revokedAt"=COALESCE("revokedAt",CURRENT_TIMESTAMP) WHERE "reservationId"=$1 AND "actorId"=$2 RETURNING *',
          [id, actorId],
        ),
      );
    },
  };
}
