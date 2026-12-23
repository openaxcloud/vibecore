// Recipe-only. Saved generations omit Git executable bits, so they cannot authorize a mode-preserving build.
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { DatabaseClient, Prisma } from '@vibecore/database';
import { readWorkspaceGeneration } from './saved-generation.js';
import { createSavedGenerationContext } from './saved-generation-context.js';
import { serverDeployRevisionObjectKey } from './server-deploy-transfer.js';

type Generation = Parameters<typeof createSavedGenerationContext>[1];
type Attempt = Parameters<typeof createSavedGenerationContext>[2];
type Db = Pick<DatabaseClient, '$transaction' | 'projectStorageObject'>;

const kind = 'saved-build-context';

class ContextError extends Error {
  constructor(readonly code: 'SAVED_CONTEXT_CONFLICT' | 'SAVED_CONTEXT_MODE_UNAVAILABLE') {
    super(code);
  }
}

function conflict(): never {
  throw new ContextError('SAVED_CONTEXT_CONFLICT');
}

export async function savedBuildContext(
  db: Db,
  generation: Generation,
  attempt: Attempt,
  operation: 'persist' | 'resume',
  purpose: 'byte-inspection-only' | 'preserve-executables',
) {
  if (purpose !== 'byte-inspection-only') {
    throw new ContextError('SAVED_CONTEXT_MODE_UNAVAILABLE');
  }

  const ref = { ...generation };
  const scope = { ...attempt };

  if (scope.projectId !== ref.projectId || scope.workspaceId !== ref.workspaceId || scope.version !== ref.version) {
    conflict();
  }

  const archive = operation === 'persist' ? await createSavedGenerationContext(db, ref, scope) : undefined;
  const prepared = archive && { bytes: archive.bytes, binding: Object.freeze({ ...archive.binding, purpose }) };
  const key = serverDeployRevisionObjectKey(scope.deploymentId);

  const where = {
    id: scope.deploymentId,
    projectId: scope.projectId,
    workspaceId: scope.workspaceId,
    provider: 'server',
    status: 'QUEUED' as const,
  };

  return db.$transaction(async (tx) => {
    const { metadata } = await tx.deployment.findFirstOrThrow({ where, select: { metadata: true } });

    if (
      !metadata ||
      typeof metadata !== 'object' ||
      Array.isArray(metadata) ||
      metadata.queuedDispatch !== 'execution-claimed' ||
      !isDeepStrictEqual(metadata.savedGeneration, ref)
    ) {
      conflict();
    }

    if (Object.hasOwn(metadata, 'savedBuildContext')) {
      await readWorkspaceGeneration(tx, ref);

      const row = await tx.projectStorageObject.findFirstOrThrow({ where: { projectId: ref.projectId, key, kind } });
      const bytes = Buffer.from(row.contentBase64, 'base64');
      const digest = createHash('sha256').update(bytes).digest('hex');

      const binding = Object.freeze({
        ...scope,
        purpose,
        generationKey: ref.key,
        zipSha256: ref.contentHash,
        object: key,
        tarSha256: digest,
        tarByteLength: bytes.length,
      });

      if (
        row.byteLength !== bytes.length ||
        row.contentHash !== digest ||
        !isDeepStrictEqual(metadata.savedBuildContext, binding) ||
        (prepared && (!isDeepStrictEqual(prepared.binding, binding) || !bytes.equals(prepared.bytes)))
      ) {
        conflict();
      }

      return { bytes, binding };
    }

    if (!prepared) {
      conflict();
    }

    const { binding, bytes } = prepared;

    const cas = await tx.deployment.updateMany({
      where: { ...where, metadata: { equals: metadata as Prisma.InputJsonObject } },
      data: { metadata: { ...metadata, savedBuildContext: binding } as Prisma.InputJsonObject },
    });

    if (cas.count !== 1) {
      conflict();
    }

    await tx.projectStorageObject.create({
      data: {
        projectId: ref.projectId,
        key,
        kind,
        byteLength: bytes.length,
        contentHash: binding.tarSha256,
        contentBase64: bytes.toString('base64'),
      },
    });

    return prepared;
  });
}
