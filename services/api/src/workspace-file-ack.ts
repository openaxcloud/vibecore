import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { DatabaseClient } from '@vibecore/database';
import { z } from 'zod';

const identitySchema = z
  .object({
    projectId: z.string().min(1),
    workspaceId: z.string().min(1),
    incarnation: z.string().uuid(),
    revision: z.string().regex(/^[1-9][0-9]*$/),
    operation: z.string().uuid(),
    path: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,159}$/),
    before: z.null(),
    after: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();
type Identity = z.infer<typeof identitySchema>;
type Observation = (expected: Identity, challenge: string) => Promise<unknown>;

/** Called by the trusted generation producer before dispatch to the agent. */
export async function registerWorkspaceFile(db: DatabaseClient, turn: string, sequence: number, expected: unknown) {
  const parsed = identitySchema.safeParse(expected);

  if (!parsed.success) {
    return false;
  }

  const i = parsed.data;

  const scope = createHash('sha256')
    .update(JSON.stringify(['project', i.projectId]))
    .digest('hex')
    .slice(0, 32);

  return (
    (await db.$executeRaw`INSERT INTO admission_v1.generation_effect(operation,sequence,kind,dispatch,file_identity)
    SELECT o.id,${sequence},'workspace-file',${i.operation}::uuid,${JSON.stringify(i)}::jsonb
    FROM admission_v1.operation o JOIN "Workspace" w ON w.id=${i.workspaceId} AND w."projectId"=${i.projectId}
    JOIN "ProjectIdeState" s ON s."projectId"=w."projectId" AND s.version::text=${i.revision}
    WHERE o.id=${turn}::uuid AND o.scope=${scope}::uuid AND o.state='running' AND o.kind='generation'
    ON CONFLICT DO NOTHING`) === 1
  );
}

/*
 * Qualification only. The trusted caller supplies the workspace credential and
 * its scoped transport. No public HTTP route accepts a receipt or credential.
 */
export async function acknowledgeWorkspaceFile(
  db: DatabaseClient,
  dispatch: string,
  secret: string,
  read: Observation,
) {
  const rows = await db.$queryRaw<{ file_identity: unknown }[]>`SELECT file_identity FROM admission_v1.generation_effect
    WHERE dispatch=${dispatch}::uuid AND kind='workspace-file'`;

  const parsed = identitySchema.safeParse(rows[0]?.file_identity);

  if (!secret || !parsed.success || parsed.data.operation !== dispatch) {
    return false;
  }

  const i = parsed.data;
  const challenge = randomUUID();

  const reply = z
    .object({ proof: z.string().regex(/^[0-9a-f]{64}$/) })
    .strict()
    .safeParse(await read(i, challenge));
  const proof = createHmac('sha256', secret)
    .update(
      JSON.stringify([
        'vc-file-observation-v1',
        challenge,
        i.projectId,
        i.workspaceId,
        i.incarnation,
        i.revision,
        i.operation,
        i.path,
        i.after,
      ]),
    )
    .digest();

  if (!reply.success || !timingSafeEqual(proof, Buffer.from(reply.data.proof, 'hex'))) {
    return false;
  }

  const scope = createHash('sha256')
    .update(JSON.stringify(['project', i.projectId]))
    .digest('hex')
    .slice(0, 32);

  return db.$transaction(async (tx) => {
    const files = await tx.$queryRaw<{ file: unknown }[]>`SELECT f AS file FROM "ProjectIdeState" s
      JOIN "Workspace" w ON w."projectId"=s."projectId"
      CROSS JOIN LATERAL jsonb_array_elements(s.state->'files'->'entries') f
      WHERE w.id=${i.workspaceId} AND w."projectId"=${i.projectId} AND s.version::text=${i.revision}
      AND f->>'path'=${i.path} LIMIT 2 FOR SHARE OF s,w`;

    const file = z.object({ content: z.string(), encoding: z.enum(['utf8']).optional() }).safeParse(files[0]?.file);

    if (
      files.length !== 1 ||
      !file.success ||
      createHash('sha256').update(file.data.content).digest('hex') !== i.after
    ) {
      return false;
    }

    const count = await tx.$executeRaw`INSERT INTO admission_v1.effect_ack(operation,sequence,kind,receipt)
      SELECT e.operation,e.sequence,e.kind,e.dispatch FROM admission_v1.generation_effect e
      JOIN admission_v1.operation o ON o.id=e.operation
      WHERE e.dispatch=${dispatch}::uuid AND e.kind='workspace-file' AND e.file_identity=${JSON.stringify(i)}::jsonb
      AND o.scope=${scope}::uuid AND o.kind='generation' AND o.state='running'
      ON CONFLICT DO NOTHING`;

    return count === 1;
  });
}
