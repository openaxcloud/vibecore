import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it, vi } from 'vitest';
import {
  bindBeforeEnqueue,
  claimQueuedExecution,
  dispatchPendingSource,
  enqueueBoundSource,
  readQueuedSource,
} from './queued-source-binding.js';
import { serverDeployRevisionObjectKey } from './server-deploy-transfer.js';
import type { DatabaseClient } from '@vibecore/database';
const scope = { deploymentId: 'd', projectId: 'p', workspaceId: 'w' };
const b = Buffer.from('fixture B');
const input = {
  object: serverDeployRevisionObjectKey('d'),
  sha256: createHash('sha256').update(b).digest('hex'),
  installCommand: '',
  buildCommand: 'build B',
};
function fixture(initial: Record<string, unknown> = { access: { protected: true } }) {
  let metadata: Record<string, unknown> = structuredClone(initial);
  const findFirstOrThrow = vi.fn(async () => ({ metadata: structuredClone(metadata), status: 'QUEUED' }));
  const updateMany = vi.fn(async ({ data, where }) => {
    expect(where).toMatchObject({
      id: 'd',
      projectId: 'p',
      workspaceId: 'w',
      status: 'QUEUED',
      provider: 'server',
      metadata: { equals: expect.any(Object) },
    });
    if (!isDeepStrictEqual(where.metadata.equals, metadata)) return { count: 0 };
    metadata = structuredClone(data.metadata);
    return { count: 1 };
  });
  return {
    db: { deployment: { findFirstOrThrow, updateMany } } as unknown as DatabaseClient,
    updateMany,
    metadata: () => metadata,
  };
}
it('binds before enqueue and reads B after serialization; replaced bytes fail the runner digest check', async () => {
  const f = fixture();
  let job = '';
  await enqueueBoundSource(f.db, scope, input, async (payload) => {
    expect(f.metadata()).toMatchObject({ access: { protected: true }, queuedSource: input });
    job = JSON.stringify(payload);
  });
  const source = await readQueuedSource(f.db, JSON.parse(job));
  expect(source.revision.buildCommand).toBe('build B');
  const dir = mkdtempSync(join(tmpdir(), 'bound-bytes-'));
  try {
    const check = () =>
      execFileSync('sha256sum', ['-c', '-'], {
        cwd: dir,
        input: source.revision.sha256 + '  revision.tgz\n',
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    writeFileSync(join(dir, 'revision.tgz'), b);
    check();
    writeFileSync(join(dir, 'revision.tgz'), 'fixture C');
    expect(check).toThrow();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  await expect(readQueuedSource(f.db, { ...scope, workspaceId: 'other' })).rejects.toThrow();
});
it('never dispatches on failed compare-and-set or missing binding', async () => {
  const f = fixture();
  f.updateMany.mockResolvedValueOnce({ count: 0 });
  const dispatch = vi.fn();
  await expect(enqueueBoundSource(f.db, scope, input, dispatch)).rejects.toThrow();
  expect(dispatch).not.toHaveBeenCalled();
  await expect(readQueuedSource(f.db, scope)).rejects.toThrow();
});

it('does not dispatch again when enqueue acknowledgement was lost', async () => {
  const f = fixture();
  const dispatch = vi.fn(async () => {
    throw new Error('acknowledgement unavailable');
  });
  await expect(enqueueBoundSource(f.db, scope, input, dispatch)).rejects.toThrow('acknowledgement');
  await expect(enqueueBoundSource(f.db, scope, input, dispatch)).rejects.toMatchObject({
    code: 'QUEUED_SOURCE_ALREADY_BOUND_OR_STARTED',
  });
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect((await readQueuedSource(f.db, scope)).revision.sha256).toBe(input.sha256);
});

it('resumes a retained job after a lost acknowledgement without a second enqueue', async () => {
  const before = fixture();
  const queue: string[] = [];
  const enqueue = vi.fn(async (job) => {
    queue.push(JSON.stringify(job));
    throw new Error('ack lost after acceptance');
  });
  await expect(enqueueBoundSource(before.db, scope, input, enqueue)).rejects.toThrow('ack lost');
  const restarted = fixture(JSON.parse(JSON.stringify(before.metadata())));
  expect(queue).toHaveLength(1);
  const job = JSON.parse(queue[0]);
  expect(job).toMatchObject({ ...scope, sourceMode: 'queued' });
  const resumed = await readQueuedSource(restarted.db, job);
  expect(resumed.revision).toMatchObject({ ...scope, ...input });
  expect(enqueue).toHaveBeenCalledTimes(1);
  expect(restarted.updateMany).not.toHaveBeenCalled();
});

it('recovers a committed pending intent once across competing dispatchers', async () => {
  const before = fixture();
  await bindBeforeEnqueue(before.db, scope, input);
  expect(before.metadata().queuedDispatch).toBe('pending');
  const restarted = fixture(before.metadata());
  const send = vi.fn(async () => {
    expect(restarted.metadata().queuedDispatch).toBe('dispatching');
  });
  const results = await Promise.allSettled([
    dispatchPendingSource(restarted.db, scope, send),
    dispatchPendingSource(restarted.db, scope, send),
  ]);
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  expect(send).toHaveBeenCalledTimes(1);
  expect(restarted.metadata()).toMatchObject({ access: { protected: true }, queuedSource: input });
});
it('leaves an unobserved dispatch in doubt after restart', async () => {
  const f = fixture();
  const send = vi.fn(async () => {
    throw new Error('unknown outcome');
  });
  await expect(enqueueBoundSource(f.db, scope, input, send)).rejects.toThrow('unknown outcome');
  const restarted = fixture(f.metadata());
  await expect(dispatchPendingSource(restarted.db, scope, send)).rejects.toMatchObject({
    code: 'QUEUED_SOURCE_DISPATCH_NOT_PENDING',
  });
  expect(send).toHaveBeenCalledTimes(1);
  expect(restarted.updateMany).not.toHaveBeenCalled();
});
it('rejects a pending intent with a binding from another workspace before claiming it', async () => {
  const f = fixture({ queuedSource: { ...input, ...scope, workspaceId: 'other' }, queuedDispatch: 'pending' });
  const send = vi.fn();
  await expect(dispatchPendingSource(f.db, scope, send)).rejects.toMatchObject({
    code: 'QUEUED_SOURCE_BINDING_INVALID',
  });
  expect(f.updateMany).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

const expectedRevision = { ...scope, ...input };
const dispatchMetadata = { queuedDispatch: 'dispatching', queuedSource: expectedRevision };

it('grants only one execution against a dispatched binding and refuses it after restart', async () => {
  const f = fixture(dispatchMetadata);
  const effect = vi.fn();
  const run = async () => effect(await claimQueuedExecution(f.db, scope, expectedRevision));
  const results = await Promise.allSettled([run(), run()]);
  expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
  expect(effect).toHaveBeenCalledExactlyOnceWith({ mode: 'queued', revision: expectedRevision });
  expect(f.metadata()).toEqual({ ...dispatchMetadata, queuedDispatch: 'execution-claimed' });

  const restarted = fixture(f.metadata());
  await expect(claimQueuedExecution(restarted.db, scope, expectedRevision)).rejects.toThrow();
  expect(restarted.updateMany).not.toHaveBeenCalled();
});

it.each([
  ['unknown dispatch state', { ...dispatchMetadata, queuedDispatch: 'unknown' }, expectedRevision],
  ['binding absent', { queuedDispatch: 'dispatching' }, expectedRevision],
  ['other workspace', dispatchMetadata, { ...expectedRevision, workspaceId: 'other' }],
  ['other digest', dispatchMetadata, { ...expectedRevision, sha256: 'c'.repeat(64) }],
  ['other plan', dispatchMetadata, { ...expectedRevision, buildCommand: 'build C' }],
] as const)('rejects %s without claiming', async (_name, metadata, expected) => {
  const f = fixture(metadata);
  await expect(claimQueuedExecution(f.db, scope, expected)).rejects.toThrow();
  expect(f.updateMany).not.toHaveBeenCalled();
});

it('consumes the emitted job once at the internal build route and refuses promotion without observed bytes', async () => {
  const { buildApiApp } = await import('./app.js');
  const { TestApiStore: testApiStore } = await import('./tests/test-api-store.js');
  const f = fixture();
  const store = new testApiStore();
  const livePlan = { ...input };

  let job = '';
  await enqueueBoundSource(f.db, scope, livePlan, async (payload) => {
    job = JSON.stringify(payload);
  });
  livePlan.buildCommand = 'build C';

  const build = vi.fn(async (claim: Awaited<ReturnType<typeof claimQueuedExecution>>) => {
    expect(f.metadata()).toMatchObject({ queuedDispatch: 'execution-claimed' });
    expect(claim.revision).toEqual({ ...scope, ...input });
    expect(claim.revision.buildCommand).not.toBe(livePlan.buildCommand);

    return { exitCode: 0, output: '', timedOut: false, phase: 'Succeeded' };
  });
  vi.stubEnv('INTERNAL_API_SHARED_SECRET', 'local-fixture-only');

  try {
    const app = await buildApiApp({ store, queuedBuildRecipe: { db: f.db, build } });

    try {
      const send = () =>
        app.inject({
          method: 'POST',
          url: '/internal/deployments/build',
          headers: {
            authorization: 'Bearer local-fixture-only',
            'content-type': 'application/json',
          },
          payload: job,
        });

      const result = await send();
      expect(result.statusCode).toBe(409);
      expect(result.json()).toEqual({ code: 'SOURCE_OBSERVATION_MISSING_TRUSTED_BYTE_OBSERVATION' });
      expect((await send()).statusCode).toBeGreaterThanOrEqual(400);
      expect(build).toHaveBeenCalledTimes(1);
      expect(f.metadata()).toMatchObject({ queuedDispatch: 'execution-claimed' });
    } finally {
      await app.close();
    }
  } finally {
    vi.unstubAllEnvs();
  }
});
