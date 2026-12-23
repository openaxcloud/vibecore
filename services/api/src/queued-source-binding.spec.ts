import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it, vi } from 'vitest';
import { enqueueBoundSource, readQueuedSource } from './queued-source-binding.js';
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
function fixture() {
  let metadata: Record<string, unknown> = { access: { protected: true } };
  const findFirstOrThrow = vi.fn(async () => ({ metadata: structuredClone(metadata), status: 'QUEUED' }));
  const updateMany = vi.fn(async ({ data, where }) => {
    expect(where).toMatchObject({
      id: 'd',
      projectId: 'p',
      workspaceId: 'w',
      status: 'QUEUED',
      provider: 'server',
      metadata: { equals: metadata },
    });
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
  await expect(enqueueBoundSource(f.db, scope, input, dispatch)).rejects.toThrow('already bound');
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect((await readQueuedSource(f.db, scope)).revision.sha256).toBe(input.sha256);
});
