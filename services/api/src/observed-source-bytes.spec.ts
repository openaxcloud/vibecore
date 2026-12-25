import { execFileSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { expect, it } from 'vitest';
import { observeSourceBytes, requireObservedSource } from './observed-source-bytes.js';
import { serverDeployRevisionObjectKey } from './server-deploy-transfer.js';

const b = Buffer.from('synthetic source B\n');

const source = {
  projectId: 'project',
  deploymentId: 'deployment',
  podUid: 'pod-attempt-1',
  object: serverDeployRevisionObjectKey('deployment'),
  expectedSha256: execFileSync('sha256sum', { input: b, encoding: 'utf8' }).split(' ')[0],
};

it('measures B across chunks and binds the observation to the exact attempt and object', async () => {
  const receipt = await observeSourceBytes(source, Readable.from([b.subarray(0, 3), b.subarray(3)]));
  expect(requireObservedSource(source, receipt)).toMatchObject({
    observedSha256: source.expectedSha256,
    bytes: b.length,
  });

  for (const field of ['podUid', 'projectId', 'deploymentId', 'object', 'expectedSha256'] as const) {
    expect(() => requireObservedSource({ ...source, [field]: 'other' }, receipt)).toThrow(
      'SOURCE_OBSERVATION_DIFFERENT_SOURCE_BINDING',
    );
  }
  expect(() => requireObservedSource(source, JSON.parse(JSON.stringify(receipt)))).toThrow(
    'SOURCE_OBSERVATION_MISSING_TRUSTED_BYTE_OBSERVATION',
  );
});
it('rejects C, missing observations and a digest declared in application output', async () => {
  await expect(observeSourceBytes(source, Readable.from([Buffer.from('synthetic source C\n')]))).rejects.toThrow(
    'SOURCE_OBSERVATION_ARCHIVE_DIGEST_MISMATCH',
  );

  for (const missing of [undefined, source.expectedSha256, { ...source, observedSha256: source.expectedSha256 }]) {
    expect(() => requireObservedSource(source, missing)).toThrow('SOURCE_OBSERVATION_MISSING_TRUSTED_BYTE_OBSERVATION');
  }
});
