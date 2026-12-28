import { z } from 'zod';

const id = z.string().regex(/^\S+$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);

const receipt = z.object({
  operationId: id,
  instanceId: id,
  projectId: id,
  organizationId: id,
  environment: z.enum(['development', 'production']),
  attemptToken: id,
});

const applied = receipt.extend({ receiptId: id, targetId: id, bindingVersion: z.number().int().positive() });

const evidence = z.object({
  expectedBindingVersion: z.number().int().nonnegative(),
  appliedBindingVersion: z.number().int().positive(),
  pendingFenceTokens: z.array(z.string()).length(0),
  targetId: id,
  archive: receipt.extend({
    archiveId: id,
    manifestSha256: digest,
    sourceInstanceId: id,
    sourceSystemIdentifier: id,
    targetTimestamp: id,
    expectedReadbackSha256: digest,
  }),
  target: receipt.extend({ targetId: id, systemIdentifier: id }),
  quiescence: receipt.extend({ receiptId: id }),
  readback: applied.extend({
    systemIdentifier: id,
    previousPoolClosed: z.literal(true),
    newConnection: z.literal(true),
    observedReadbackSha256: digest,
  }),
  release: applied,
});

/** Recheck persisted JSON on each read. Fenced retries may span several attempt tokens. */
export function hasCutoverEvidence(
  restore: { id: string; databaseInstanceId: string; targetTimestamp?: string | Date | null },
  instance: { id: string; projectId: string; organizationId: string; environment: string },
  journal: unknown,
) {
  const parsed = evidence.safeParse(journal);

  if (!parsed.success || restore.databaseInstanceId !== instance.id) {
    return false;
  }

  const { archive, target, quiescence, readback, release, targetId, expectedBindingVersion, appliedBindingVersion } =
    parsed.data;

  const time = restore.targetTimestamp;

  return (
    [archive, target, quiescence, readback, release].every(
      (entry) =>
        entry.operationId === restore.id &&
        entry.instanceId === instance.id &&
        entry.projectId === instance.projectId &&
        entry.organizationId === instance.organizationId &&
        entry.environment === instance.environment,
    ) &&
    archive.sourceInstanceId === instance.id &&
    archive.targetTimestamp === (time instanceof Date ? time.toISOString() : time) &&
    archive.sourceSystemIdentifier === target.systemIdentifier &&
    readback.systemIdentifier === target.systemIdentifier &&
    target.targetId === targetId &&
    appliedBindingVersion === expectedBindingVersion + 1 &&
    [readback, release].every(
      (entry) => entry.targetId === targetId && entry.bindingVersion === appliedBindingVersion,
    ) &&
    readback.observedReadbackSha256 === archive.expectedReadbackSha256
  );
}
