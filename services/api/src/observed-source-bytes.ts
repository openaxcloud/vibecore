import { createHash } from 'node:crypto';
import { serverDeployRevisionObjectKey } from './server-deploy-transfer.js';

/*
 * Internal only. A future trusted reader must supply the pod UID and the exact archive
 * stream handed to extraction. Nothing in the current build API supplies that stream.
 */
class SourceObservationError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

type Source = Readonly<{
  projectId: string;
  deploymentId: string;
  podUid: string;
  object: string;
  expectedSha256: string;
}>;

const issued = new WeakSet<object>();

export async function observeSourceBytes(source: Source, archive: AsyncIterable<Uint8Array>) {
  const binding = { ...source };

  if (
    !binding.projectId ||
    !binding.deploymentId ||
    !binding.podUid ||
    binding.object !== serverDeployRevisionObjectKey(binding.deploymentId) ||
    !/^[0-9a-f]{64}$/.test(binding.expectedSha256)
  ) {
    throw new SourceObservationError('SOURCE_OBSERVATION_INVALID_SOURCE_BINDING');
  }

  const hash = createHash('sha256');

  let bytes = 0;

  for await (const chunk of archive) {
    if (!(chunk instanceof Uint8Array)) {
      throw new SourceObservationError('SOURCE_OBSERVATION_EXPECTED_ARCHIVE_BYTES');
    }

    hash.update(chunk);
    bytes += chunk.byteLength;
  }

  const observedSha256 = hash.digest('hex');

  if (!bytes || observedSha256 !== binding.expectedSha256) {
    throw new SourceObservationError('SOURCE_OBSERVATION_ARCHIVE_DIGEST_MISMATCH');
  }

  const receipt = Object.freeze({ ...binding, observedSha256, bytes });
  issued.add(receipt);

  return receipt;
}

export function requireObservedSource(source: Source, receipt: unknown) {
  if (!receipt || typeof receipt !== 'object' || !issued.has(receipt)) {
    throw new SourceObservationError('SOURCE_OBSERVATION_MISSING_TRUSTED_BYTE_OBSERVATION');
  }

  const observed = receipt as Awaited<ReturnType<typeof observeSourceBytes>>;

  if (
    observed.projectId !== source.projectId ||
    observed.deploymentId !== source.deploymentId ||
    observed.podUid !== source.podUid ||
    observed.object !== source.object ||
    observed.observedSha256 !== source.expectedSha256
  ) {
    throw new SourceObservationError('SOURCE_OBSERVATION_DIFFERENT_SOURCE_BINDING');
  }

  return observed;
}
