// Internal preparation only. Call after workspace authorization and before enqueue.
// The worker must enter this reader from an explicit pinned job kind even if metadata disappears.
import { isDeepStrictEqual } from 'node:util';
import type { DatabaseClient, Prisma } from '@vibecore/database';
import { serverDeployRevisionObjectKey } from './server-deploy-transfer.js';

type Db = Pick<DatabaseClient, 'deployment'>;
type Scope = { projectId: string; workspaceId: string; deploymentId: string };
type Input = { object: string; sha256: string; installCommand: string; buildCommand: string | null };

class QueuedSourceError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

function decode(scope: Scope, value: unknown) {
  if (!value || typeof value !== 'object') throw new QueuedSourceError('QUEUED_SOURCE_BINDING_MISSING');
  const v = value as Record<string, unknown>;
  if (
    !scope.workspaceId ||
    v.projectId !== scope.projectId ||
    v.workspaceId !== scope.workspaceId ||
    v.deploymentId !== scope.deploymentId ||
    v.object !== serverDeployRevisionObjectKey(scope.deploymentId) ||
    typeof v.sha256 !== 'string' ||
    !/^[0-9a-f]{64}$/.test(v.sha256) ||
    typeof v.installCommand !== 'string' ||
    !(v.buildCommand === null || typeof v.buildCommand === 'string')
  ) {
    throw new QueuedSourceError('QUEUED_SOURCE_BINDING_INVALID');
  }
  return {
    ...scope,
    object: serverDeployRevisionObjectKey(scope.deploymentId),
    sha256: v.sha256,
    installCommand: v.installCommand,
    buildCommand: v.buildCommand,
  };
}

async function rowFor(db: Db, scope: Scope) {
  const row = await db.deployment.findFirstOrThrow({
    where: { id: scope.deploymentId, projectId: scope.projectId, workspaceId: scope.workspaceId, provider: 'server' },
    select: { metadata: true, status: true },
  });
  if (!row.metadata || typeof row.metadata !== 'object' || Array.isArray(row.metadata))
    throw new QueuedSourceError('QUEUED_SOURCE_METADATA_INVALID');
  return { metadata: row.metadata, status: row.status };
}

async function replaceQueuedMetadata(
  db: Db,
  scope: Scope,
  original: Prisma.InputJsonObject,
  changes: Prisma.InputJsonObject,
) {
  const result = await db.deployment.updateMany({
    where: {
      id: scope.deploymentId,
      projectId: scope.projectId,
      workspaceId: scope.workspaceId,
      provider: 'server',
      status: 'QUEUED',
      metadata: { equals: original },
    },
    data: { metadata: { ...original, ...changes } },
  });
  if (result.count !== 1) throw new QueuedSourceError('QUEUED_SOURCE_ADMISSION_CONFLICT');
}

export async function bindBeforeEnqueue(db: Db, scope: Scope, source: Input) {
  const binding = decode(scope, { ...source, ...scope });
  const { metadata, status } = await rowFor(db, scope);
  if (status !== 'QUEUED' || Object.hasOwn(metadata, 'queuedSource') || Object.hasOwn(metadata, 'queuedDispatch'))
    throw new QueuedSourceError('QUEUED_SOURCE_ALREADY_BOUND_OR_STARTED');
  await replaceQueuedMetadata(db, scope, metadata as Prisma.InputJsonObject, {
    queuedSource: binding,
    queuedDispatch: 'pending',
  });
}

type Enqueue = (job: Scope & { sourceMode: 'queued' }) => Promise<void>;

export async function dispatchPendingSource(db: Db, scope: Scope, enqueue: Enqueue) {
  const { metadata, status } = await rowFor(db, scope);
  if (status !== 'QUEUED' || metadata.queuedDispatch !== 'pending')
    throw new QueuedSourceError('QUEUED_SOURCE_DISPATCH_NOT_PENDING');
  decode(scope, metadata.queuedSource);
  await replaceQueuedMetadata(db, scope, metadata as Prisma.InputJsonObject, { queuedDispatch: 'dispatching' });
  // A crash on either side of this call is ambiguous. Never reset the claim on retry.
  await enqueue({ ...scope, sourceMode: 'queued' });
}

// Inactive. Only the winner may start effects; an ambiguous claim must never be reset on retry.
export async function claimQueuedExecution(db: Db, scope: Scope, expectedRevision: Scope & Input) {
  const { metadata, status } = await rowFor(db, scope);

  if (status !== 'QUEUED' || metadata.queuedDispatch !== 'dispatching') {
    throw new QueuedSourceError('QUEUED_SOURCE_PINNED_EXECUTION_IS_NOT_CLAIMABLE');
  }

  const revision = decode(scope, metadata.queuedSource);

  if (!isDeepStrictEqual(revision, decode(scope, expectedRevision))) {
    throw new QueuedSourceError('QUEUED_SOURCE_PINNED_EXECUTION_REVISION_MISMATCH');
  }

  await replaceQueuedMetadata(db, scope, metadata as Prisma.InputJsonObject, { queuedDispatch: 'execution-claimed' });

  return { mode: 'queued' as const, revision };
}

export async function readQueuedSource(db: Db, scope: Scope) {
  const { metadata, status } = await rowFor(db, scope);
  if (status !== 'QUEUED' && status !== 'BUILDING') throw new QueuedSourceError('QUEUED_SOURCE_NOT_BUILDABLE');
  return { mode: 'queued' as const, revision: decode(scope, metadata.queuedSource) };
}

// Scheduling is deliberately outside the database write. A failed admission never dispatches.
export async function enqueueBoundSource(db: Db, scope: Scope, source: Input, enqueue: Enqueue) {
  await bindBeforeEnqueue(db, scope, source);
  await dispatchPendingSource(db, scope, enqueue);
}

export async function transitionSavedGeneration(
  db: Db,
  scope: Scope,
  ref: Awaited<ReturnType<typeof import('./saved-generation.js').saveWorkspaceGeneration>>,
  from: 'pending' | 'dispatching',
) {
  const { metadata, status } = await rowFor(db, scope);

  if (
    status !== 'QUEUED' ||
    metadata.queuedDispatch !== from ||
    ref.projectId !== scope.projectId ||
    ref.workspaceId !== scope.workspaceId ||
    !isDeepStrictEqual(metadata.savedGeneration, ref)
  ) {
    throw new QueuedSourceError('QUEUED_SOURCE_ADMISSION_CONFLICT');
  }

  await replaceQueuedMetadata(db, scope, metadata as Prisma.InputJsonObject, {
    queuedDispatch: from === 'pending' ? 'dispatching' : 'execution-claimed',
  });
}
