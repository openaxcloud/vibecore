import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, writeFile, unlink, rm, lstat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { signAgentToken } from '@vibecore/workspace-sdk';
import { expect, it } from 'vitest';
import { buildWorkspaceAgentApp } from './app.js';

it('recovers a published inode after interruption, checks the manifest again, and never repeats the write', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mutation-journal-'));
  const root = join(dir, 'workspace'),
    journal = join(dir, 'journal');
  await mkdir(root);
  await mkdir(journal, { mode: 0o700 });
  const workspaceId = 'local-w',
    secret = 'local-only-secret',
    content = 'synthetic B';
  const digest = (s: string) => createHash('sha256').update(s).digest('hex');
  const identity = {
    projectId: 'local-p',
    workspaceId,
    incarnation: randomUUID(),
    revision: 'B',
    operation: randomUUID(),
    path: 'example.txt',
    before: null,
    after: digest(content),
  };
  const headers = { authorization: 'Bearer ' + signAgentToken({ workspaceId, secret, expiresAt: Date.now() + 60000 }) };
  const url = '/internal/files/create-observed';
  let manifest = 'B';
  let interrupted = true;
  const options = {
    workspaceRoot: root,
    workspaceId,
    tokenSecret: secret,
    mutationJournal: {
      directory: journal,
      projectId: identity.projectId,
      incarnation: identity.incarnation,
      async matchesManifest(i: typeof identity) {
        return manifest === i.revision && i.after === digest(content);
      },
    },
  };
  let agent = buildWorkspaceAgentApp(options);
  const call = (patch: object = {}) =>
    agent.inject({ method: 'POST', headers, url, payload: { ...identity, content, ...patch } });
  try {
    agent.addHook('onSend', async (_req, reply, body) => {
      if (interrupted && reply.statusCode === 200) {
        interrupted = false;
        throw Error('lost response');
      }
      return body;
    });
    expect((await call()).statusCode).toBe(500);
    const first = await lstat(join(root, identity.path));
    const abandoned = { ...identity, operation: randomUUID(), path: 'interrupted.txt' };
    const child = spawnSync(
      process.execPath,
      [
        '--experimental-strip-types',
        '--input-type=module',
        '-e',
        `
      import {createObserved} from ${JSON.stringify(new URL('./mutation-journal.ts', import.meta.url).href)};
      import {readFileSync,existsSync} from 'node:fs';
      const {root,journal,identity,content}=JSON.parse(readFileSync(0,'utf8'));
      await createObserved({directory:journal,projectId:identity.projectId,incarnation:identity.incarnation,
        async matchesManifest(){
          if(existsSync(root+'/'+identity.path)) process.exit(73);
          return true;
        }},root,identity.workspaceId,4096,{...identity,content});
    `,
      ],
      { input: JSON.stringify({ root, journal, identity: abandoned, content }), timeout: 5000 },
    );
    expect(child.status).toBe(73);
    const abandonedInode = (await lstat(join(root, abandoned.path))).ino;
    expect(await readFile(join(journal, abandoned.operation, 'intent'), 'utf8')).toContain(abandoned.operation);
    await expect(lstat(join(journal, abandoned.operation, 'observed'))).rejects.toMatchObject({ code: 'ENOENT' });
    await agent.close();
    agent = buildWorkspaceAgentApp(options);
    expect((await call(abandoned)).statusCode).toBe(200);
    expect((await lstat(join(root, abandoned.path))).ino).toBe(abandonedInode);
    expect(await readFile(join(journal, abandoned.operation, 'observed'), 'utf8')).toBe(abandoned.after);
    expect((await call()).statusCode).toBe(200);
    expect((await lstat(join(root, identity.path))).ino).toBe(first.ino);
    manifest = 'C';
    expect((await call()).statusCode).toBe(409);
    manifest = 'B';
    expect((await call({ revision: 'C' })).statusCode).toBe(409);
    expect((await call({ incarnation: randomUUID() })).statusCode).toBe(409);
    await writeFile(join(root, identity.path), 'user C');
    expect((await call()).statusCode).toBe(409);
    expect(await readFile(join(root, identity.path), 'utf8')).toBe('user C');
    expect((await call({ operation: randomUUID(), before: digest('user C') })).statusCode).toBe(409);
    expect((await call({ operation: randomUUID() })).statusCode).toBe(409);
    await unlink(join(root, identity.path));
    await writeFile(join(root, identity.path), content);
    expect((await call()).statusCode).toBe(409);
    await unlink(join(root, identity.path));
    expect((await call()).statusCode).toBe(409);
    await expect(lstat(join(root, identity.path))).rejects.toMatchObject({ code: 'ENOENT' });
    const race = await Promise.all(
      [randomUUID(), randomUUID()].map((operation) => call({ operation, path: 'race.txt' })),
    );
    expect(race.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    const disabled = buildWorkspaceAgentApp({ workspaceRoot: root, workspaceId, tokenSecret: secret });
    try {
      expect(
        (await disabled.inject({ method: 'POST', url, headers, payload: { ...identity, content } })).statusCode,
      ).toBe(404);
    } finally {
      await disabled.close();
    }
  } finally {
    await agent.close();
    await rm(dir, { recursive: true, force: true });
  }
});
