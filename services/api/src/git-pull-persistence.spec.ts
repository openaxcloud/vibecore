import { execFile, execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, it, vi } from 'vitest';
import { buildApiApp } from './app.js';
import { TestApiStore } from './tests/test-api-store.js';

it.each(['github', 'github-private'] as const)(
  'honors %s pull access and preserves revisions after reconnect',
  checkPull,
  30000,
);

async function checkPull(sourceType: 'github' | 'github-private') {
  const root = await mkdtemp(join(tmpdir(), 'ide-pull-'));
  vi.stubEnv('PROJECT_STORAGE_DIR', root);

  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();

  const store = new TestApiStore();

  const start = () =>
    buildApiApp({ store, loggerStream: { write: () => undefined }, emailProvider: { send: async () => undefined } });

  let app = await start();
  let onFetch: (() => Promise<void>) | undefined;

  let requests = 0;

  const server = createServer(async (req, res) => {
    requests++;

    const path = req.url?.split('?')[0] ?? '';

    if (req.method !== 'GET' || !/^\/(HEAD|info\/refs|objects\/(info\/packs|[a-f0-9]{2}\/[a-f0-9]{38}))$/.test(path)) {
      res.writeHead(404).end();
      return;
    }

    if (path === '/info/refs' && onFetch) {
      const run = onFetch;
      onFetch = undefined;
      await run();
    }

    const bytes = await readFile(join(root, 'seed', '.git', path)).catch(() => null);

    if (!bytes) {
      res.writeHead(404).end();
      return;
    }

    res.end(bytes);
  });

  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

    const addr = server.address();

    if (!addr || typeof addr === 'string') {
      throw Error();
    }

    const reg = await app.inject({
      method: 'POST',
      url: '/auth/register',
      payload: {
        email: 'pull@example.invalid',
        name: 'Fixture',
        password: 'synthetic-pass',
        organizationName: 'Fixture',
      },
    });
    expect(reg.statusCode).toBe(201);

    const { token, organization } = reg.json();

    const project = await store.createProject({
      organizationId: organization.id,
      name: 'Pull',
      slug: 'pull',
      sourceType,
    });

    const cwd = join(root, project.id);
    const source = join(root, 'seed');
    git(root, 'init', '-b', 'main', 'seed');

    const publish = async (value: string) => {
      await writeFile(join(source, 'proof.txt'), value);
      git(source, 'add', '.');
      git(source, 'commit', '-m', value);
      git(source, 'update-server-info');
    };
    await publish('A');
    await promisify(execFile)('git', ['clone', 'http://127.0.0.1:' + addr.port + '/', project.id], {
      cwd: root,
      timeout: 8000,
    });
    await store.upsertProjectIdeState({
      projectId: project.id,
      state: { files: { entries: [{ path: 'proof.txt', content: 'A' }] }, chat: { messages: [] } },
    });

    const request = async (op: string) => {
      const origin = app.server.address();

      if (!origin || typeof origin === 'string') {
        throw Error();
      }

      return fetch('http://127.0.0.1:' + origin.port + '/projects/' + project.id + '/git/' + op, {
        method: op === 'status' ? 'GET' : 'POST',
        headers: {
          authorization: 'Bearer ' + token,
          ...(op === 'status' ? {} : { 'content-type': 'application/json' }),
        },
        body: op === 'status' ? undefined : JSON.stringify({ branch: 'main' }),
      });
    };
    await app.listen({ host: '127.0.0.1', port: 0 });
    await publish('B');

    if (sourceType === 'github-private') {
      const outsider = await app.inject({
        method: 'POST',
        url: '/auth/register',
        payload: {
          email: 'other@example.invalid',
          password: 'synthetic-pass',
          name: 'Other',
          organizationName: 'Other',
        },
      });
      expect(outsider.statusCode).toBe(201);

      const forbidden = await app.inject({
        method: 'POST',
        url: '/projects/' + project.id + '/git/pull',
        headers: { authorization: 'Bearer ' + outsider.json().token },
        payload: { branch: 'main' },
      });
      expect([403, 404]).toContain(forbidden.statusCode);
      expect(forbidden.json().code).not.toBe('PRIVATE_GIT_PULL_UNAVAILABLE');

      const before = await store.getProjectIdeState(project.id);
      const local = git(cwd, 'rev-parse', 'HEAD');
      const remote = git(source, 'rev-parse', 'HEAD');
      const baseline = requests;
      expect(local).not.toBe(remote);

      for (let attempt = 0; attempt < 2; attempt++) {
        if (attempt === 1) {
          await writeFile(join(cwd, 'proof.txt'), 'unsaved');
        }

        const denied = await request('pull');
        expect.soft(denied.status).toBe(409);
        expect.soft(await denied.json()).toMatchObject({ code: 'PRIVATE_GIT_PULL_UNAVAILABLE' });
        expect(await readFile(join(cwd, 'proof.txt'), 'utf8')).toBe(attempt === 0 ? 'A' : 'unsaved');
        await app.close();
        app = await start();
        await app.listen({ host: '127.0.0.1', port: 0 });
      }

      expect.soft(requests).toBe(baseline);
      expect.soft(git(cwd, 'rev-parse', 'HEAD')).toBe(local);
      expect.soft(git(source, 'rev-parse', 'HEAD')).toBe(remote);
      expect(await readFile(join(cwd, 'proof.txt'), 'utf8')).toBe('unsaved');
      expect(await store.getProjectIdeState(project.id)).toEqual(before);

      return;
    }

    const pulled = await request('pull');
    expect(pulled.status).toBe(200);
    expect(await pulled.json()).toMatchObject({ pulled: true, branch: 'main' });
    expect(git(cwd, 'rev-parse', 'HEAD')).toBe(git(source, 'rev-parse', 'HEAD'));
    expect(await readFile(join(cwd, 'proof.txt'), 'utf8')).toBe('B');

    const version = (await store.getProjectIdeState(project.id))!.version;
    await app.close();
    app = await start();
    await app.listen({ host: '127.0.0.1', port: 0 });
    expect((await request('pull')).status).toBe(200);

    const status = await request('status');
    expect(status.status).toBe(200);
    expect.soft(await readFile(join(cwd, 'proof.txt'), 'utf8')).toBe('B');
    expect.soft(git(cwd, 'status', '--porcelain')).toBe('');
    expect((await store.getProjectIdeState(project.id))?.state).toMatchObject({
      files: { entries: [{ path: 'proof.txt', content: 'B' }] },
    });
    expect((await store.getProjectIdeState(project.id))?.version).toBe(version);

    const editDuringFetch = (value: string) => async () => {
      const latest = (await store.getProjectIdeState(project.id))!;
      await store.upsertProjectIdeState({
        projectId: project.id,
        expectedVersion: latest.version,
        state: { chat: { messages: [{ id: 'local' }] }, files: { entries: [{ path: 'proof.txt', content: value }] } },
      });
    };
    onFetch = editDuringFetch('B');
    await writeFile(join(source, 'image.bin'), Buffer.from([0, 255, 0]));
    await publish('C');
    expect((await request('pull')).status).toBe(200);
    expect((await store.getProjectIdeState(project.id))?.state).toMatchObject({
      chat: { messages: [{ id: 'local' }] },
      files: {
        entries: expect.arrayContaining([
          expect.objectContaining({ path: 'image.bin', encoding: 'base64', content: 'AP8A' }),
          expect.objectContaining({ path: 'proof.txt', content: 'C' }),
        ]),
      },
    });
    await rm(join(source, 'image.bin'));
    await publish('D');
    expect((await request('pull')).status).toBe(200);
    expect((await store.getProjectIdeState(project.id))?.state).toMatchObject({
      files: { entries: [{ path: 'proof.txt', content: 'D' }] },
    });

    onFetch = editDuringFetch('editor');
    await publish('E');

    const conflict = await request('pull');
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({ code: 'IDE_STATE_CONTENDED' });
    expect((await request('pull')).status).toBe(409);
    expect((await store.getProjectIdeState(project.id))?.state).toMatchObject({
      files: { entries: [{ path: 'proof.txt', content: 'editor' }] },
    });
    expect(git(cwd, 'show', 'HEAD:proof.txt')).toBe('E');
    expect((await request('status')).status).toBe(200);
    expect(await readFile(join(cwd, 'proof.txt'), 'utf8')).toBe('editor');
  } finally {
    await app.close();
    server.closeAllConnections();
    server.close();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
}
