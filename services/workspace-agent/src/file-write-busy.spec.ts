import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { signAgentToken } from '@vibecore/workspace-sdk';
import { expect, it, vi } from 'vitest';
import { buildWorkspaceAgentApp } from './app.js';

vi.mock('node:fs/promises', async (load) => {
  const fs = await load<typeof import('node:fs/promises')>();
  return { ...fs, writeFile: vi.fn(fs.writeFile) };
});

it('keeps an authenticated file mutation busy until its filesystem operation settles', async () => {
  const root = await mkdtemp(join(tmpdir(), 'idle-write-'));
  const workspaceId = 'fixture';
  const secret = 'local-workspace-only';
  const app = buildWorkspaceAgentApp({ workspaceRoot: root, workspaceId, tokenSecret: secret });
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  vi.mocked(writeFile).mockImplementationOnce(async (...args) => {
    entered.resolve();
    await release.promise;

    return fs.writeFile(...args);
  });

  const token = signAgentToken({ workspaceId, secret, expiresAt: Date.now() + 60_000 });

  const write = app
    .inject({
      method: 'POST',
      url: '/files/write',
      headers: { authorization: 'Bearer ' + token },
      payload: { path: 'saved.txt', content: 'B' },
    })
    .then((reply) => reply.statusCode);

  try {
    await entered.promise;
    expect((await app.inject('/busy')).json()).toEqual({ busy: true, buildCount: 0 });
    release.resolve();
    expect(await write).toBe(200);
    expect(await readFile(join(root, 'saved.txt'), 'utf8')).toBe('B');
    expect((await app.inject('/busy')).json()).toEqual({ busy: false, buildCount: 0 });
  } finally {
    release.resolve();
    await write;
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});
