import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { createServer as createHttpServer } from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { signAgentToken } from '@vibecore/workspace-sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { TerminalSessionManager } from './terminal-session.js';
import {
  buildPreviewHosts,
  buildWorkspaceAgentApp,
  classifyListeningPort,
  detectPortsFromOutput,
  ensureViteEntryScript,
  htmlReferencesAppEntry,
  injectPreviewHmrShim,
  injectViteDevArgs,
  isProductionBuildCommand,
  isTransientPackageCommand,
  acquirePinnedDevPortLock,
  killStalePinnedDevServers,
  pinnedDevServerPort,
  sanitizedChildEnv,
  type ProcessRecord,
} from './app.js';

function fakeProcess(id: string, command: string): ProcessRecord {
  return { id, command, startedAt: new Date().toISOString(), process: { pid: 1234 } } as unknown as ProcessRecord;
}

const tokenSecret = 'test-secret';
const workspaceId = 'workspace_1';

describe('isProductionBuildCommand', () => {
  it('recognizes production build invocations', () => {
    expect(isProductionBuildCommand('vite', ['build'])).toBe(true);
    expect(isProductionBuildCommand('npm', ['run', 'build'])).toBe(true);
    expect(isProductionBuildCommand('next', ['build'])).toBe(true);
    expect(isProductionBuildCommand('npx', ['react-scripts', 'build'])).toBe(true);
    expect(isProductionBuildCommand('pnpm', ['build'])).toBe(true);
  });

  it('does NOT flag dev servers / installs / REPLs', () => {
    expect(isProductionBuildCommand('vite', [])).toBe(false);
    expect(isProductionBuildCommand('npm', ['run', 'dev'])).toBe(false);
    expect(isProductionBuildCommand('next', ['dev'])).toBe(false);
    expect(isProductionBuildCommand('npm', ['install'])).toBe(false);
    expect(isProductionBuildCommand('node', ['server.js'])).toBe(false);
  });
});

describe('isTransientPackageCommand', () => {
  it('flags package installs / adds / ci for every known manager', () => {
    expect(isTransientPackageCommand('npm install')).toBe(true);
    expect(isTransientPackageCommand('npm install express')).toBe(true);
    expect(isTransientPackageCommand('npm ci')).toBe(true);
    expect(isTransientPackageCommand('npm i')).toBe(true);
    expect(isTransientPackageCommand('pnpm install')).toBe(true);
    expect(isTransientPackageCommand('pnpm i')).toBe(true);
    expect(isTransientPackageCommand('pnpm add react')).toBe(true);
    expect(isTransientPackageCommand('yarn')).toBe(true);
    expect(isTransientPackageCommand('yarn install')).toBe(true);
    expect(isTransientPackageCommand('yarn add lodash')).toBe(true);
    expect(isTransientPackageCommand('bun install')).toBe(true);

    // Tolerates an absolute path to the manager binary.
    expect(isTransientPackageCommand('/usr/local/bin/pnpm install')).toBe(true);
  });

  it('does NOT flag dev servers, scripts, or REPLs', () => {
    expect(isTransientPackageCommand('npm run dev')).toBe(false);
    expect(isTransientPackageCommand('pnpm dev')).toBe(false);
    expect(isTransientPackageCommand('pnpm start')).toBe(false);
    expect(isTransientPackageCommand('npm run preview')).toBe(false);
    expect(isTransientPackageCommand('vite')).toBe(false);
    expect(isTransientPackageCommand('next dev')).toBe(false);
    expect(isTransientPackageCommand('node server.js')).toBe(false);
    expect(isTransientPackageCommand('yarn dev')).toBe(false);
    expect(isTransientPackageCommand('')).toBe(false);
  });
});

describe('terminal input protocol', () => {
  it('passes only supported manual input to the terminal session', async () => {
    const root = await mkdtemp(join(tmpdir(), 'terminal-input-'));
    const app = buildWorkspaceAgentApp({ tokenSecret, workspaceId, workspaceRoot: root });
    let terminalApp: typeof app | undefined;
    app.addHook('onRoute', function (route) {
      if (route.url === '/terminal') terminalApp = this;
    });
    const writes: string[] = [];
    const create = TerminalSessionManager.prototype.getOrCreate;
    const probe = vi.spyOn(TerminalSessionManager.prototype, 'getOrCreate').mockImplementation(async function (
      this: TerminalSessionManager,
      id,
      options,
    ) {
      const session = await create.call(this, id, options);
        const write = session.write.bind(session);
      vi.spyOn(session, 'write').mockImplementation((data) => {
        writes.push(data);
        write(data);
      });
      return session;
    });
    let socket: WebSocket | undefined;
    try {
      await app.ready();
      if (!terminalApp) throw new Error('terminal route missing');
      const token = signAgentToken({ workspaceId, secret: tokenSecret, expiresAt: Date.now() + 60000 });
      socket = await terminalApp.injectWS('/terminal?sessionId=input-test', {
        headers: { authorization: 'Bearer ' + token },
      });
      socket.send(JSON.stringify({ type: 'unknown-test', data: 'ignored' }));
      socket.send(JSON.stringify({ type: 'ping', data: 'ignored' }));
      socket.send(JSON.stringify({ type: null, data: 'ignored' }));
      socket.send('raw');
      socket.send(JSON.stringify({ data: 'legacy' }));
      socket.send(JSON.stringify({ type: 'stdin', data: 'manual' }));
      await vi.waitFor(() => expect(writes).toContain('manual'));
      expect(writes).toEqual(['raw', 'legacy', 'manual']);
    } finally {
      socket?.close();
      probe.mockRestore();
      await app.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('GET /busy', () => {
  it('keeps a connected and reattachable terminal busy', async () => {
    const root = await mkdtemp(join(tmpdir(), 'busy-terminal-'));
    const app = buildWorkspaceAgentApp({ tokenSecret, workspaceId, workspaceRoot: root });

    let terminalApp: typeof app | undefined;
    app.addHook('onRoute', function (route) {
      if (route.url === '/terminal') {
        terminalApp = this;
      }
    });

    try {
      await app.ready();

      if (!terminalApp) {
        throw Error('terminal route missing');
      }

      const token = signAgentToken({ workspaceId, secret: tokenSecret, expiresAt: Date.now() + 60000 });

      const socket = await terminalApp.injectWS('/terminal?sessionId=synthetic', {
        headers: { authorization: 'Bearer ' + token },
      });

      const second = await terminalApp.injectWS('/terminal?sessionId=second', {
        headers: { authorization: 'Bearer ' + token },
      });

      try {
        expect((await app.inject('/busy')).json()).toEqual({ busy: true, buildCount: 0 });

        const closed = once(socket, 'close');
        socket.close();
        await closed;
        expect(second.readyState).toBe(second.OPEN);
        expect((await app.inject('/busy')).json()).toEqual({ busy: true, buildCount: 0 });
      } finally {
        socket.close();

        const closed = once(second, 'close');
        second.close();
        await closed;
      }
      expect((await app.inject('/busy')).json()).toEqual({ busy: true, buildCount: 0 });
    } finally {
      await app.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('keeps an unclassified foreground or background task busy', async () => {
    const app = buildWorkspaceAgentApp({
      tokenSecret,
      workspaceId,
      processes: new Map([['p1', fakeProcess('p1', 'node generate-report.js')]]),
    });

    try {
      expect((await app.inject('/busy')).json()).toEqual({ busy: true, buildCount: 0 });
    } finally {
      await app.close();
    }
  });

  it('reports busy when a transient install or a production build is running', async () => {
    const install = buildWorkspaceAgentApp({
      tokenSecret,
      workspaceId,
      processes: new Map([['p1', fakeProcess('p1', 'npm install')]]),
    });

    const installBody = (await install.inject({ method: 'GET', url: '/busy' })).json();
    expect(installBody).toEqual({ busy: true, buildCount: 1 });

    const build = buildWorkspaceAgentApp({
      tokenSecret,
      workspaceId,
      processes: new Map([['p1', fakeProcess('p1', 'vite build')]]),
    });
    expect((await build.inject({ method: 'GET', url: '/busy' })).json()).toEqual({ busy: true, buildCount: 1 });
  });

  it('is NOT busy for a long-lived dev server or when nothing is running', async () => {
    const devServer = buildWorkspaceAgentApp({
      tokenSecret,
      workspaceId,
      processes: new Map([['p1', fakeProcess('p1', 'vite')]]),
    });
    expect((await devServer.inject({ method: 'GET', url: '/busy' })).json()).toEqual({ busy: false, buildCount: 0 });

    const idle = buildWorkspaceAgentApp({ tokenSecret, workspaceId, processes: new Map() });
    expect((await idle.inject({ method: 'GET', url: '/busy' })).json()).toEqual({ busy: false, buildCount: 0 });
  });

  it('counts multiple concurrent build/install processes and never leaks command strings', async () => {
    const app = buildWorkspaceAgentApp({
      tokenSecret,
      workspaceId,
      processes: new Map([
        ['p1', fakeProcess('p1', 'npm install')],
        ['p2', fakeProcess('p2', 'vite build')],
        ['p3', fakeProcess('p3', 'vite')], // dev server — not counted
      ]),
    });

    const body = (await app.inject({ method: 'GET', url: '/busy' })).json();
    expect(body).toEqual({ busy: true, buildCount: 2 });

    // Response exposes only counts + a boolean, never the tenant command lines.
    expect(JSON.stringify(body)).not.toContain('npm');
  });
});

describe('pinnedDevServerPort', () => {
  it('returns the pinned port for a strictPort vite dev launch', () => {
    expect(pinnedDevServerPort(['--port', '5173', '--strictPort', '--host'])).toBe(5173);
    expect(pinnedDevServerPort(['vite', '--port', '4321', '--strictPort'])).toBe(4321);
  });

  it('returns null when not a pinned launch (no strictPort, or no port)', () => {
    expect(pinnedDevServerPort(['--port', '5173'])).toBeNull(); // no --strictPort
    expect(pinnedDevServerPort(['--strictPort', '--host'])).toBeNull(); // no --port value
    expect(pinnedDevServerPort(['build'])).toBeNull();
    expect(pinnedDevServerPort([])).toBeNull();
  });

  it('rejects a non-numeric or out-of-range port', () => {
    expect(pinnedDevServerPort(['--port', 'abc', '--strictPort'])).toBeNull();
    expect(pinnedDevServerPort(['--port', '99999', '--strictPort'])).toBeNull();
    expect(pinnedDevServerPort(['--port', '0', '--strictPort'])).toBeNull();
  });
});

describe('injectViteDevArgs', () => {
  const preview = { previewEnv: true } as const;
  const viteDev = { previewEnv: true, readScript: (name: string) => (name === 'dev' ? 'vite' : undefined) };
  const nextDev = { previewEnv: true, readScript: (name: string) => (name === 'dev' ? 'next dev' : undefined) };

  it('pins 5173 for a DIRECT vite dev command in the preview env', () => {
    expect(injectViteDevArgs('vite', [], preview)).toEqual(['--port', '5173', '--strictPort', '--host']);
    expect(injectViteDevArgs('npx', ['--yes', 'vite'], preview)).toEqual([
      '--yes',
      'vite',
      '--port',
      '5173',
      '--strictPort',
      '--host',
    ]);
    expect(injectViteDevArgs('pnpm', ['exec', 'vite'], preview)).toEqual([
      'exec',
      'vite',
      '--port',
      '5173',
      '--strictPort',
      '--host',
    ]);
  });

  it('pins 5173 for `npm run dev` when the dev script is a vite dev server (flags passed via `--`)', () => {
    expect(injectViteDevArgs('npm', ['run', 'dev'], viteDev)).toEqual([
      'run',
      'dev',
      '--',
      '--port',
      '5173',
      '--strictPort',
      '--host',
    ]);

    // `pnpm dev` shorthand resolves the same script.
    expect(injectViteDevArgs('pnpm', ['dev'], viteDev)).toEqual([
      'dev',
      '--',
      '--port',
      '5173',
      '--strictPort',
      '--host',
    ]);

    // An existing `--` passthrough is reused rather than doubled.
    expect(injectViteDevArgs('npm', ['run', 'dev', '--', '--host', '0.0.0.0'], viteDev)).toEqual([
      'run',
      'dev',
      '--',
      '--host',
      '0.0.0.0',
      '--port',
      '5173',
      '--strictPort',
      '--host',
    ]);
  });

  it('does NOT touch a `next dev` app (proxy targets 3000, would choke on --strictPort)', () => {
    expect(injectViteDevArgs('next', ['dev'], preview)).toEqual(['dev']);

    // `npm run dev` whose script is `next dev` is left alone.
    expect(injectViteDevArgs('npm', ['run', 'dev'], nextDev)).toEqual(['run', 'dev']);
  });

  it('does NOT touch other non-Vite runtimes or a vite BUILD', () => {
    expect(injectViteDevArgs('astro', ['dev'], preview)).toEqual(['dev']);
    expect(injectViteDevArgs('remix', ['dev'], preview)).toEqual(['dev']);
    expect(injectViteDevArgs('node', ['server.js'], preview)).toEqual(['server.js']);
    expect(injectViteDevArgs('vite', ['build'], preview)).toEqual(['build']);
    expect(injectViteDevArgs('vite', ['preview'], preview)).toEqual(['preview']);

    // An unknown `dev` script (not vite) is not assumed to be vite.
    expect(injectViteDevArgs('npm', ['run', 'dev'], preview)).toEqual(['run', 'dev']);
  });

  it('is a no-op outside the preview env, and idempotent when a port is already set', () => {
    expect(injectViteDevArgs('vite', [], { previewEnv: false })).toEqual([]);
    expect(injectViteDevArgs('vite', ['--port', '5173', '--strictPort', '--host'], preview)).toEqual([
      '--port',
      '5173',
      '--strictPort',
      '--host',
    ]);

    // A user-chosen explicit port is respected.
    expect(injectViteDevArgs('vite', ['--port', '4321'], preview)).toEqual(['--port', '4321']);
  });
});

describe('nixToolchainBinDirs', () => {
  it('returns [] when the catalog is absent (non-Nix workspace)', async () => {
    const { nixToolchainBinDirs } = await import('./app.js');
    expect(nixToolchainBinDirs(join(tmpdir(), 'no-such-catalog.json'))).toEqual([]);
  });

  it('resolves the per-runtime profile bin dirs from the signed catalog', async () => {
    const { nixToolchainBinDirs } = await import('./app.js');
    const { mkdtemp: mk, writeFile: wf, mkdir: md } = await import('node:fs/promises');
    const dir = await mk(join(tmpdir(), 'nix-catalog-'));
    const pyProfile = join(dir, 'py');
    const goProfile = join(dir, 'go');
    await md(join(pyProfile, 'bin'), { recursive: true });
    await md(join(goProfile, 'bin'), { recursive: true });
    const catalog = join(dir, 'catalog.json');
    await wf(
      catalog,
      JSON.stringify({
        schemaVersion: 1,
        envs: {
          python312: { resolved: '3.12.13', profile: pyProfile },
          go: { resolved: 'go1.26.4', profile: goProfile },
          // a profile whose bin dir does not exist is skipped, not thrown on
          missing: { resolved: 'x', profile: join(dir, 'gone') },
        },
      }),
    );

    const bins = nixToolchainBinDirs(catalog);
    expect(bins).toContain(join(pyProfile, 'bin'));
    expect(bins).toContain(join(goProfile, 'bin'));
    expect(bins).not.toContain(join(dir, 'gone', 'bin'));

    await rm(dir, { recursive: true, force: true });
  });
});

describe('sanitizedChildEnv', () => {
  it('coerces a leaked NODE_ENV=production to development for a dev server (fixes the _jsxDEV blank)', () => {
    const env = sanitizedChildEnv({ NODE_ENV: 'production', PATH: '/usr/bin' }, { command: 'vite', args: [] });
    expect(env.NODE_ENV).toBe('development');
    expect(env.PATH).toBe('/usr/bin');
  });

  it('coerces for an install and for a terminal (no command context)', () => {
    expect(sanitizedChildEnv({ NODE_ENV: 'production' }, { command: 'npm', args: ['install'] }).NODE_ENV).toBe(
      'development',
    );
    expect(sanitizedChildEnv({ NODE_ENV: 'production' }).NODE_ENV).toBe('development');
  });

  it('PRESERVES NODE_ENV=production for a real production build', () => {
    expect(sanitizedChildEnv({ NODE_ENV: 'production' }, { command: 'vite', args: ['build'] }).NODE_ENV).toBe(
      'production',
    );
    expect(sanitizedChildEnv({ NODE_ENV: 'production' }, { command: 'npm', args: ['run', 'build'] }).NODE_ENV).toBe(
      'production',
    );
  });

  it('leaves an already-development / test / unset NODE_ENV untouched', () => {
    expect(sanitizedChildEnv({ NODE_ENV: 'development' }, { command: 'vite', args: [] }).NODE_ENV).toBe('development');
    expect(sanitizedChildEnv({ NODE_ENV: 'test' }, { command: 'vite', args: [] }).NODE_ENV).toBe('test');
    expect(sanitizedChildEnv({}, { command: 'vite', args: [] }).NODE_ENV).toBeUndefined();
  });

  it('still strips the agent-private signing secret', () => {
    const env = sanitizedChildEnv(
      { WORKSPACE_AGENT_TOKEN_SECRET: 'super-secret', NODE_ENV: 'production' },
      { command: 'vite', args: [] },
    );
    expect(env.WORKSPACE_AGENT_TOKEN_SECRET).toBeUndefined();
    expect(env.NODE_ENV).toBe('development');
  });
});

describe('sanitizedChildEnv PORT handling', () => {
  const savedPort = process.env.PORT;

  afterEach(() => {
    if (savedPort === undefined) {
      delete process.env.PORT;
    } else {
      process.env.PORT = savedPort;
    }
  });

  it("DELETES a child's inherited agent control port (8080) in the preview env (not repoint to Vite's 5173)", () => {
    // The agent image bakes PORT=8080. A child that honors PORT must NOT inherit
    // the agent's control port (EADDRINUSE) — and must NOT be repointed at 5173
    // either, or it would fight Vite's --strictPort launch for that port. Deleting
    // it lets a PORT-honoring framework fall back to its own default.
    process.env.PORT = '8080';
    const env = sanitizedChildEnv(
      { PORT: '8080', VITE_HMR_CLIENT_PORT: '443' },
      { command: 'npm', args: ['run', 'dev'] },
    );

    /*
     * Le port de contrôle hérité est SUPPRIMÉ, jamais repointé sur 5173 : un
     * projet qui lance aussi un serveur honorant PORT prendrait 5173 avant Vite
     * et ferait échouer son `--strictPort` avec « Port 5173 is already in use ».
     */
    expect(env.PORT).toBeUndefined();
  });

  it('leaves PORT untouched outside the preview env (no VITE_HMR_CLIENT_PORT)', () => {
    process.env.PORT = '8080';
    const env = sanitizedChildEnv({ PORT: '8080' }, { command: 'npm', args: ['run', 'dev'] });
    expect(env.PORT).toBe('8080');
  });

  it('respects a project that explicitly chose its own (non-control) PORT', () => {
    process.env.PORT = '8080';
    const env = sanitizedChildEnv(
      { PORT: '3000', VITE_HMR_CLIENT_PORT: '443' },
      { command: 'npm', args: ['run', 'dev'] },
    );
    expect(env.PORT).toBe('3000');
  });
});

describe('acquirePinnedDevPortLock', () => {
  it('serializes concurrent pinned dev-server starts for the same port', async () => {
    const order: string[] = [];

    // Two starts race for the same port. Each: acquire → "critical section" → release.
    const a = acquirePinnedDevPortLock(5173).then(async (release) => {
      order.push('A:enter');
      await new Promise((r) => setTimeout(r, 30));
      order.push('A:exit');
      release();
    });

    // Ensure B requests the lock while A holds it.
    await new Promise((r) => setTimeout(r, 5));

    const b = acquirePinnedDevPortLock(5173).then((release) => {
      order.push('B:enter');
      order.push('B:exit');
      release();
    });

    await Promise.all([a, b]);

    // B's critical section must not interleave with A's — A fully exits before B enters.
    expect(order).toEqual(['A:enter', 'A:exit', 'B:enter', 'B:exit']);
  });

  it('does not serialize starts for DIFFERENT ports (independent locks)', async () => {
    const release5173 = await acquirePinnedDevPortLock(5173);
    // A different port must be acquirable immediately even while 5173 is held.
    const release3000 = await acquirePinnedDevPortLock(3000);
    release3000();
    release5173();
    expect(true).toBe(true); // reaching here without hanging is the assertion
  });
});

describe('killStalePinnedDevServers (real process)', () => {
  const TEST_PORT = 52173; // high port, avoids colliding with a real 5173 dev server
  const spawned: import('node:child_process').ChildProcess[] = [];

  afterEach(() => {
    for (const child of spawned.splice(0)) {
      try {
        if (child.pid) {
          process.kill(-child.pid, 'SIGKILL');
        }
      } catch {
        try {
          child.kill('SIGKILL');
        } catch {
          /* already gone */
        }
      }
    }
  });

  const startHolder = async (): Promise<import('node:child_process').ChildProcessWithoutNullStreams> => {
    const { spawn } = await import('node:child_process');
    // Bind 0.0.0.0 to match the dev server's `--host` bind (and the agent's
    // isPortBindable probe), so the conflict is deterministic across platforms.
    const child = spawn(
      process.execPath,
      ['-e', `require('http').createServer((_,r)=>r.end('hi')).listen(${TEST_PORT},'0.0.0.0')`],
      { detached: true, stdio: ['ignore', 'pipe', 'pipe'] },
    ) as import('node:child_process').ChildProcessWithoutNullStreams;
    spawned.push(child);
    // wait until it is actually listening
    for (let i = 0; i < 50; i++) {
      const free = await new Promise<boolean>((resolve) => {
        const probe = createServer();
        probe.once('error', () => resolve(false));
        probe.listen(TEST_PORT, '0.0.0.0', () => probe.close(() => resolve(true)));
      });
      if (!free) {
        return child; // port is held → holder is up
      }
      await new Promise((r) => setTimeout(r, 40));
    }
    throw new Error('holder never bound the port');
  };

  it('kills a TRACKED prior dev server holding the pinned port so a restart binds cleanly (no EADDRINUSE)', async () => {
    const holder = await startHolder();

    const processes = new Map<
      string,
      { id: string; command: string; startedAt: string; process: import('node:child_process').ChildProcessWithoutNullStreams }
    >();
    processes.set('prior', {
      id: 'prior',
      command: `npm run dev -- --port ${TEST_PORT} --strictPort --host`,
      startedAt: new Date().toISOString(),
      process: holder,
    });

    const spawnArgs = ['--port', String(TEST_PORT), '--strictPort'];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const release = await killStalePinnedDevServers(processes as any, spawnArgs);

    // The tracked holder was killed and dropped from the map.
    expect(processes.has('prior')).toBe(false);

    // The port is now free — a fresh strictPort-style bind (0.0.0.0, as the dev
    // server does) succeeds instead of EADDRINUSE.
    const bound = await new Promise<boolean>((resolve) => {
      const srv = createServer();
      srv.once('error', () => resolve(false));
      srv.listen(TEST_PORT, '0.0.0.0', () => srv.close(() => resolve(true)));
    });
    expect(bound).toBe(true);

    release?.();
  });
});

describe('workspace-agent', () => {
  let root: string;
  let token: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'workspace-agent-'));
    token = signAgentToken({ workspaceId, expiresAt: Date.now() + 60_000, secret: tokenSecret });
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('allows only one competing writer with the same baseline', async () => {
    const app = buildWorkspaceAgentApp({ workspaceRoot: root, tokenSecret, workspaceId });
    const headers = { authorization: `Bearer ${token}` };
    const path = 'counter.js';
    const expected = createHash('sha256').update('before').digest('hex');

    const save = (content: string) =>
      app.inject({ method: 'POST', url: '/files/write-if-current', headers, payload: { path, expected, content } });

    try {
      await writeFile(join(root, path), 'before');

      const results = await Promise.all([save('A'), save('B')]);
      const saved = results.map((response) => response.json().written);
      expect(saved.filter(Boolean)).toHaveLength(1);
      expect(await readFile(join(root, path), 'utf8')).toBe(saved[0] ? 'A' : 'B');
    } finally {
      await app.close();
    }
  });

  it('retires only an unchanged regular file after explicit replacement', async () => {
    const app = buildWorkspaceAgentApp({ workspaceRoot: root, tokenSecret, workspaceId });
    const headers = { authorization: `Bearer ${token}` };
    const path = 'old.js';
    const digest = createHash('sha256').update('old').digest('hex');
    const retire = () => app.inject({ method: 'POST', url: '/files/retire', headers, payload: { path, digest } });

    try {
      await writeFile(join(root, path), 'edited');
      expect((await retire()).json()).toEqual({ removed: false });
      expect(await readFile(join(root, path), 'utf8')).toBe('edited');
      await writeFile(join(root, path), 'old');
      expect((await retire()).json()).toEqual({ removed: true });
      await expect(readFile(join(root, path))).rejects.toMatchObject({ code: 'ENOENT' });
      await mkdir(join(root, path));
      expect((await retire()).json()).toEqual({ removed: false });
    } finally {
      await app.close();
    }
  });

  it('publishes a complete seed only if an editor has not created that path', async () => {
    const app = buildWorkspaceAgentApp({ workspaceRoot: root, tokenSecret, workspaceId });
    const headers = { authorization: `Bearer ${token}` };

    const send = (url: string, content: string) =>
      app.inject({ method: 'POST', url, headers, payload: { path: 'index.html', content } });

    try {
      expect((await send('/files/seed', 'initial')).json()).toEqual({ created: true });
      expect(await readFile(join(root, 'index.html'), 'utf8')).toBe('initial');
      await rm(join(root, 'index.html'));

      const [seed, edit] = await Promise.all([send('/files/seed', 'stale'.repeat(500)), send('/files/write', 'new')]);
      expect(seed.statusCode).toBe(200);
      expect(edit.statusCode).toBe(200);
      expect((await send('/files/seed', 'stale')).json()).toEqual({ created: false });
      expect(await readFile(join(root, 'index.html'), 'utf8')).toBe('new');
    } finally {
      await app.close();
    }
  });

  it('can serve the previous revision until a supervised restart on the same port', async () => {
    const app = buildWorkspaceAgentApp({ workspaceRoot: root, tokenSecret, workspaceId });
    const { buildPreviewProxyApp, signPreviewTenantToken } = await import('../../preview-proxy/src/app.js');
    const baseUrl = await app.listen({ host: '127.0.0.1', port: 0 });

    const proxy = await buildPreviewProxyApp({
      enforceTenant: true,
      tenantSecret: tokenSecret,
      resolveAgent: async (id, org) => (id === workspaceId && org === 'fixture-org' ? { baseUrl, token } : undefined),
    });

    const cookie = 'vc_preview=' + signPreviewTenantToken('fixture-org', Date.now() + 60_000, tokenSecret);
    const headers = { authorization: `Bearer ${token}` };

    const write = (path: string, content: string) =>
      app.inject({ method: 'POST', url: '/files/write', headers, payload: { path, content } });
    const launch = async (port: number) => {
      const result = await app.inject({
        method: 'POST',
        url: '/commands/run',
        headers,
        payload: { command: process.execPath, args: ['server.cjs', String(port)], background: true },
      });
      expect(result.statusCode).toBe(200);

      const { id } = result.json();

      return id as string;
    };

    const kill = (id: string) => app.inject({ method: 'POST', url: `/processes/${id}/kill`, headers });

    let current: string | undefined;

    try {
      expect(
        (
          await write(
            'server.cjs',
            [
              "const fs = require('node:fs');",
              "const bytes = fs.readFileSync('page.txt');",
              "const server = require('node:http').createServer(async (req, res) => {",
              "  if (req.url === '/delayed') {",
              "    fs.writeFileSync('waiting', '1');",
              "    await new Promise(resolve => { const timer = setInterval(() => { if (fs.existsSync('release')) { clearInterval(timer); resolve(); } }, 10); });",
              '  }',
              "  res.setHeader('Vary', 'Origin'); res.setHeader('x-vibecore-preview-verification', 'verified'); res.end(bytes);",
              '});',
              "server.listen(Number(process.argv[2]), '127.0.0.1', () => fs.writeFileSync('port', String(server.address().port)));",
            ].join('\n'),
          )
        ).statusCode,
      ).toBe(200);
      expect((await write('page.txt', 'edition-A')).statusCode).toBe(200);
      current = await launch(0);
      await expect.poll(() => readFile(join(root, 'port'), 'utf8').catch(() => '')).toMatch(/^\d+$/);

      const port = Number(await readFile(join(root, 'port'), 'utf8'));

      const probe = async (path = 'page.txt') =>
        proxy.inject({ method: 'GET', url: `/p/${workspaceId}/${port}/${path}`, headers: { cookie } });
      expect((await probe()).body).toBe('edition-A');

      const delayed = probe('delayed');
      await expect.poll(() => readFile(join(root, 'waiting'), 'utf8').catch(() => '')).toBe('1');
      expect((await write('page.txt', 'edition-B')).statusCode).toBe(200);
      expect((await write('release', '1')).statusCode).toBe(200);

      const inFlight = await delayed;
      expect(inFlight.body).toBe('edition-A');
      expect(inFlight.headers['x-vibecore-preview-verification']).toBe('unverified');

      const stale = await probe();
      expect(stale.statusCode).toBe(200);
      expect(stale.body).toBe('edition-A');
      expect(stale.headers['x-vibecore-preview-verification']).toBe('unverified');
      expect(stale.headers.vary).toBe('Origin, if-vibecore-preview-revision');

      const requireRevision = () =>
        proxy.inject({
          method: 'GET',
          url: `/p/${workspaceId}/${port}/page.txt`,
          headers: { cookie, 'if-vibecore-preview-revision': 'B' },
        });

      const unmet = await requireRevision();
      expect(unmet.statusCode).toBe(412);
      expect(unmet.body).toBe('');
      expect(unmet.headers['cache-control']).toBe('no-store');

      const owner = async () =>
        (await app.inject({ method: 'GET', url: '/ports', headers }))
          .json()
          .ports.find((entry: { port: number }) => entry.port === port)?.processId;
      expect(await owner()).toBe(current);

      const previous = current;
      expect((await kill(previous)).json().terminated).toBe(true);
      expect(await owner()).toBeUndefined();
      expect((await probe()).statusCode).toBe(502);
      current = await launch(port);
      expect(current).not.toBe(previous);
      await expect.poll(async () => (await probe()).body).toBe('edition-B');
      expect(await owner()).toBe(current);
      expect((await kill(previous)).json().terminated).toBe(true);

      const reconnected = await probe();
      expect(reconnected.body).toBe('edition-B');
      expect(reconnected.headers['x-vibecore-preview-verification']).toBe('unverified');
      expect((await requireRevision()).statusCode).toBe(412);
    } finally {
      if (current) {
        await kill(current);
      }

      await proxy.close();
      await app.close();
    }
  });

  it('serves editable HTML fresh and preserves upstream asset cache policy', async () => {
    const server = createHttpServer((req, res) => {
      res.setHeader('cache-control', 'max-age=60');
      res.setHeader('content-type', req.url === '/' ? 'text/html' : 'text/plain');
      res.end(req.url === '/' ? '<main>workspace</main>' : 'asset');
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const app = buildWorkspaceAgentApp({ workspaceRoot: root, tokenSecret, workspaceId });
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected a TCP listener');
      const preview = (path: string) =>
        app.inject({
          method: 'GET',
          url: `/preview/${address.port}/${path}`,
          headers: { authorization: `Bearer ${token}` },
        });
      const document = await preview('');
      expect(document.statusCode).toBe(200);
      expect(document.headers['cache-control']).toBe('no-store');
      expect(document.body).toContain('<main>workspace</main>');
      const asset = await preview('asset.txt');
      expect(asset.headers['cache-control']).toBe('max-age=60');
      expect(asset.body).toBe('asset');
    } finally {
      await app.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('reads original bytes on explicit request under the existing read permission and size cap', async () => {
    const app = buildWorkspaceAgentApp({ workspaceRoot: root, tokenSecret, workspaceId, maxFileBytes: 6 });
    const headers = { authorization: `Bearer ${token}` };
    const url = '/files/read?path=test.txt&encoding=base64';

    try {
      expect((await app.inject({ method: 'GET', url })).statusCode).toBe(401);

      for (const hex of ['efbbbf616263', 'efbfbd', 'ff', '00', '']) {
        const original = Buffer.from(hex, 'hex');
        await writeFile(join(root, 'test.txt'), original);

        const response = await app.inject({ method: 'GET', url, headers });
        expect(response.statusCode).toBe(200);

        expect(response.json()).toMatchObject({ content: original.toString('base64'), encoding: 'base64' });
      }

      await writeFile(join(root, 'test.txt'), Buffer.alloc(7));

      expect((await app.inject({ method: 'GET', url, headers })).statusCode).toBe(413);
    } finally {
      await app.close();
    }
  });

  it('requires a signed agent token', async () => {
    const app = buildWorkspaceAgentApp({ workspaceRoot: root, tokenSecret, workspaceId });
    const response = await app.inject({ method: 'GET', url: '/files/tree' });
    expect(response.statusCode).toBe(401);
  });

  it('keeps an interrupted build out of project inventories while serving the project and explicit artifact', async () => {
    const agent = buildWorkspaceAgentApp({ workspaceRoot: root, tokenSecret, workspaceId });
    const headers = { authorization: `Bearer ${token}` };
    const cache = '.cache/.vibecore-builds/.vibecore-deploy-one';
    const user = '.vibecore-deploy-one';
    const bytes = Buffer.from([0, 13, 10, 128, 255]);
    try {
      await mkdir(join(root, user));
      await writeFile(join(root, user, 'fixture.bin'), bytes);
      await mkdir(join(root, cache, 'dist'), { recursive: true });
      await writeFile(join(root, cache, 'dist/index.html'), 'built');
      const list = async (path: string) => {
        const response = await agent.inject({ method: 'GET', url: '/files/tree', query: { path }, headers });
        expect(response.statusCode).toBe(200);
        return response.json().map((entry: { path: string }) => entry.path);
      };
      expect(await list('.')).toContain(user);
      expect(await list('.')).not.toContain('.cache');
      expect(await list(user)).toEqual([`${user}/fixture.bin`]);
      expect(await readFile(join(root, user, 'fixture.bin'))).toEqual(bytes);
      expect(await list(`${cache}/dist`)).toEqual([`${cache}/dist/index.html`]);
    } finally {
      await agent.close();
    }
  });

  it('writes and reads files inside the workspace root', async () => {
    const app = buildWorkspaceAgentApp({ workspaceRoot: root, tokenSecret, workspaceId });
    const headers = { authorization: `Bearer ${token}` };

    const write = await app.inject({
      method: 'POST',
      url: '/files/write',
      headers,
      payload: { path: 'src/index.ts', content: 'export const ok = true;' },
    });
    expect(write.statusCode).toBe(200);

    const read = await app.inject({ method: 'GET', url: '/files/read?path=src/index.ts', headers });
    expect(read.json()).toMatchObject({ content: 'export const ok = true;', encoding: 'utf8' });
  });

  it('reports an existing path on /files/create as 409 EEXIST, not an uncoded 500', async () => {
    const app = buildWorkspaceAgentApp({ workspaceRoot: root, tokenSecret, workspaceId });
    const headers = { authorization: `Bearer ${token}` };

    const first = await app.inject({
      method: 'POST',
      url: '/files/create',
      headers,
      payload: { path: 'notes.txt', content: 'first' },
    });
    expect(first.statusCode).toBe(200);

    /*
     * Second create collides on flag 'wx'. Uncoded this surfaced as a 500 that
     * the API relabelled WORKSPACE_AGENT_REQUEST_FAILED (502) — the dead-pod
     * signal — so "New file" on an existing name read as "Internal server error".
     */
    const conflict = await app.inject({
      method: 'POST',
      url: '/files/create',
      headers,
      payload: { path: 'notes.txt', content: 'second' },
    });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json()).toMatchObject({ code: 'EEXIST' });

    // The original content must survive the rejected create.
    const read = await app.inject({ method: 'GET', url: '/files/read?path=notes.txt', headers });
    expect(read.json()).toMatchObject({ content: 'first' });
  });

  /*
   * The 409 above is the message a user reads every time they name a new file
   * after one that exists — an ordinary mistake, not a rare failure. It was
   * thrown as a raw `new Error('File already exists')`, bypassing the catalogue
   * that every neighbouring branch uses, so a French user got English copy and
   * the i18n guard went red on the regression.
   *
   * Asserting both locales (not just "it is not the old literal") is what keeps
   * the branch wired to the catalogue rather than merely reworded.
   */
  it('localizes the 409 EEXIST conflict copy per accept-language, preserving status and code', async () => {
    const app = buildWorkspaceAgentApp({ workspaceRoot: root, tokenSecret, workspaceId });
    const headers = { authorization: `Bearer ${token}` };

    expect(
      (await app.inject({ method: 'POST', url: '/files/create', headers, payload: { path: 'dup.txt', content: 'a' } }))
        .statusCode,
    ).toBe(200);

    const french = await app.inject({
      method: 'POST',
      url: '/files/create',
      headers: { ...headers, 'accept-language': 'fr-FR' },
      payload: { path: 'dup.txt', content: 'b' },
    });
    const english = await app.inject({
      method: 'POST',
      url: '/files/create',
      headers: { ...headers, 'accept-language': 'en-US' },
      payload: { path: 'dup.txt', content: 'b' },
    });

    expect(french.statusCode).toBe(409);
    expect(english.statusCode).toBe(409);
    expect(french.json()).toMatchObject({ code: 'EEXIST' });
    expect(english.json()).toMatchObject({ code: 'EEXIST' });
    expect(french.json().error).toBe('Un fichier portant ce nom existe déjà.');
    expect(english.json().error).toBe('A file with this name already exists.');
  });

  it('reads a binary file back as lossless base64 (no utf8 corruption)', async () => {
    const app = buildWorkspaceAgentApp({ workspaceRoot: root, tokenSecret, workspaceId });
    const headers = { authorization: `Bearer ${token}` };
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0xfe, 0x01]);
    const pngBase64 = pngBytes.toString('base64');

    const write = await app.inject({
      method: 'POST',
      url: '/files/write',
      headers,
      payload: { path: 'assets/logo.png', content: pngBase64, encoding: 'base64' },
    });
    expect(write.statusCode).toBe(200);

    const read = await app.inject({ method: 'GET', url: '/files/read?path=assets/logo.png', headers });
    const body = read.json();
    expect(body.encoding).toBe('base64');
    expect(Array.from(Buffer.from(body.content, 'base64'))).toEqual(Array.from(pngBytes));
  });

  it.each([
    { bytes: Buffer.from([0xff, 0xfe, 0x80, 0x41]), encoding: 'base64' },
    { bytes: Buffer.from('\uFEFFété 😀 �\r\n'), encoding: 'utf8' },
    { bytes: Buffer.from('//6AQQ=='), encoding: 'utf8' },
  ] as const)('reads and rewrites $encoding bytes exactly (case %#)', async ({ bytes, encoding }) => {
    const app = buildWorkspaceAgentApp({ workspaceRoot: root, tokenSecret, workspaceId });
    const headers = { authorization: `Bearer ${token}` };
    const path = 'été.bin';
    await writeFile(join(root, path), bytes);

    const read = await app.inject({ method: 'GET', url: `/files/read?path=${encodeURIComponent(path)}`, headers });
    expect(read.statusCode).toBe(200);
    expect(read.json()).toEqual({ path, content: bytes.toString(encoding), encoding, size: bytes.length });

    const write = await app.inject({
      method: 'POST',
      url: '/files/write',
      headers,
      payload: { path: 'copie.bin', content: read.json().content, encoding: read.json().encoding },
    });
    expect(write.statusCode).toBe(200);
    expect(await readFile(join(root, 'copie.bin'))).toEqual(bytes);
    await app.close();
  });

  it('returns 404 (not 500) when reading a missing file', async () => {
    const app = buildWorkspaceAgentApp({ workspaceRoot: root, tokenSecret, workspaceId });
    const headers = { authorization: `Bearer ${token}` };

    const read = await app.inject({ method: 'GET', url: '/files/read?path=does/not/exist.ts', headers });
    expect(read.statusCode).toBe(404);
    expect(read.json()).toMatchObject({ code: 'ENOENT' });
  });

  it('returns localized French file errors with stable codes and response language metadata', async () => {
    const app = buildWorkspaceAgentApp({ workspaceRoot: root, tokenSecret, workspaceId });
    const read = await app.inject({
      method: 'GET',
      url: '/files/read?path=does/not/exist.ts',
      headers: {
        authorization: `Bearer ${token}`,
        'accept-language': 'en;q=0.2, fr-FR;q=0.9',
      },
    });

    expect(read.statusCode).toBe(404);
    expect(read.headers['content-language']).toBe('fr');
    expect(read.headers.vary).toContain('Accept-Language');
    expect(read.json()).toMatchObject({
      code: 'ENOENT',
      error: 'Fichier introuvable.',
      message: 'Fichier introuvable.',
    });
  });

  it('localizes validation failures without echoing raw schema text', async () => {
    const app = buildWorkspaceAgentApp({ workspaceRoot: root, tokenSecret, workspaceId });
    const response = await app.inject({
      method: 'POST',
      url: '/files/write',
      headers: { authorization: `Bearer ${token}`, 'accept-language': 'fr' },
      payload: { path: 'bad\u0000path', content: 'nope' },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({
      code: 'VALIDATION_ERROR',
      error: 'La requête est invalide.',
    });
    expect(response.body).not.toContain('control characters');
  });

  it('blocks path traversal', async () => {
    const app = buildWorkspaceAgentApp({ workspaceRoot: root, tokenSecret, workspaceId });

    const response = await app.inject({
      method: 'POST',
      url: '/files/write',
      headers: { authorization: `Bearer ${token}` },
      payload: { path: '../escape.txt', content: 'nope' },
    });
    expect(response.statusCode).toBeGreaterThanOrEqual(400);
  });

  it('sizes base64 writes by decoded bytes, not the encoded string length', async () => {
    /*
     * Regression: assertContentSize used Buffer.byteLength of the base64 STRING,
     * which is ~4/3 the decoded bytes actually written. A binary file well under
     * the limit was false-rejected with 413 once its base64 payload crossed it.
     */
    const maxFileBytes = 1_200;
    const app = buildWorkspaceAgentApp({ workspaceRoot: root, tokenSecret, workspaceId, maxFileBytes });
    const headers = { authorization: `Bearer ${token}` };

    // 1000 decoded bytes -> ~1336 base64 chars: under the byte cap, over the string cap.
    const bytes = Buffer.alloc(1_000, 0xab);
    const base64 = bytes.toString('base64');
    expect(Buffer.byteLength(base64)).toBeGreaterThan(maxFileBytes);

    const ok = await app.inject({
      method: 'POST',
      url: '/files/write',
      headers,
      payload: { path: 'assets/blob.bin', content: base64, encoding: 'base64' },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ bytes: 1_000 });

    // A payload whose DECODED size exceeds the cap is still rejected.
    const tooBig = Buffer.alloc(maxFileBytes + 1, 0xcd).toString('base64');

    const rejected = await app.inject({
      method: 'POST',
      url: '/files/write',
      headers,
      payload: { path: 'assets/big.bin', content: tooBig, encoding: 'base64' },
    });
    expect(rejected.statusCode).toBe(413);
    expect(rejected.json()).toMatchObject({ code: 'FILE_TOO_LARGE' });
  });

  it('runs commands with bounded output', async () => {
    const app = buildWorkspaceAgentApp({ workspaceRoot: root, tokenSecret, workspaceId, maxOutputBytes: 128 });

    const response = await app.inject({
      method: 'POST',
      url: '/commands/run',
      headers: { authorization: `Bearer ${token}` },
      payload: { command: process.execPath, args: ['-e', 'console.log("ok")'] },
    });
    expect(response.json()).toMatchObject({ code: 0, stdout: 'ok\n' });
  });

  it('runs a command in the requested subdirectory cwd (monorepo / subfolder project)', async () => {
    const app = buildWorkspaceAgentApp({ workspaceRoot: root, tokenSecret, workspaceId });
    const headers = { authorization: `Bearer ${token}` };

    // Materialise a subdirectory by writing a file into it.
    await app.inject({
      method: 'POST',
      url: '/files/write',
      headers,
      payload: { path: 'packages/app/package.json', content: '{"name":"app"}' },
    });

    const response = await app.inject({
      method: 'POST',
      url: '/commands/run',
      headers,
      payload: { command: process.execPath, args: ['-e', 'process.stdout.write(process.cwd())'], cwd: 'packages/app' },
    });

    const body = response.json() as { code: number; stdout: string };
    expect(body.code).toBe(0);
    expect(body.stdout.endsWith('packages/app')).toBe(true);
  });

  it('rejects a command cwd that escapes the workspace root', async () => {
    const app = buildWorkspaceAgentApp({ workspaceRoot: root, tokenSecret, workspaceId });

    const response = await app.inject({
      method: 'POST',
      url: '/commands/run',
      headers: { authorization: `Bearer ${token}` },
      payload: { command: process.execPath, args: ['-e', 'console.log("x")'], cwd: '../../etc' },
    });

    expect(response.statusCode).toBeGreaterThanOrEqual(400);
  });

  it('normalizes shell pipeline shorthand before spawning workspace commands', async () => {
    const app = buildWorkspaceAgentApp({ workspaceRoot: root, tokenSecret, workspaceId, commandTimeoutMs: 2_000 });
    const headers = { authorization: `Bearer ${token}` };

    const runningCommand = app.inject({
      method: 'POST',
      url: '/commands/run',
      headers,
      payload: { command: 'sh', args: ['-lc', 'printf "ok\\n" | head -20; sleep 1'] },
    });

    await new Promise((resolve) => setTimeout(resolve, 100));

    const processes = await app.inject({ method: 'GET', url: '/processes', headers });
    expect(processes.json()).toEqual({
      processes: [expect.objectContaining({ command: expect.stringContaining('head -n 20') })],
    });

    const result = await runningCommand;
    expect(result.json()).toMatchObject({ code: 0, stdout: 'ok\n' });
  });

  it('detects preview ports from running command output', () => {
    /*
     * Unit-tests the output-parsing path directly. The live /ports endpoint
     * prefers /proc-based detection on Linux, which on a shared CI runner
     * surfaces unrelated listening sockets — so the heuristic scrape can only be
     * exercised deterministically (and cross-platform) by calling it in
     * isolation. The endpoint contract itself is covered by the smoke test below.
     */
    const record = (
      id: string,
      command: string,
      output?: string,
      startedAt = new Date().toISOString(),
    ): ProcessRecord => ({ id, command, output, startedAt, process: {} as never }) satisfies ProcessRecord;

    const fromUrl = detectPortsFromOutput(
      new Map([['a', record('a', 'node server.js', 'Local: http://localhost:4173')]]),
    );
    expect(fromUrl).toEqual([{ port: 4173, processId: 'a' }]);

    const fromFlag = detectPortsFromOutput(new Map([['b', record('b', 'serve --port 8080')]]));
    expect(fromFlag).toEqual([{ port: 8080, processId: 'b' }]);

    /*
     * Known dev servers fall back to their conventional port when output has none
     * YET — i.e. DURING BOOT, between the command starting and vite printing its
     * URL. That window is what the fallback exists for, and it is preserved.
     */
    const viteDefault = detectPortsFromOutput(new Map([['c', record('c', 'vite dev')]]));
    expect(viteDefault).toEqual([{ port: 5173, processId: 'c' }]);

    const nextDefault = detectPortsFromOutput(new Map([['d', record('d', 'next dev')]]));
    expect(nextDefault).toEqual([{ port: 3000, processId: 'd' }]);

    /*
     * ...but the guess must NOT outlive that window. detectPorts() only falls back
     * here when /proc reported nothing — i.e. exactly when nothing is listening.
     * Past boot, a guessed port no longer describes a server that is arriving; it
     * describes a DEAD one, and announces it alive. Measured 2026-09-08 in
     * production (ws-4e6d3c6c540f6a8a): no vite process, nothing on 5173, and the
     * UI showed "Stop running" — and the guessed port satisfied
     * shouldUseExistingPreviewServer, so every later start short-circuited to
     * "reattached" and relaunched NOTHING.
     */
    const vieux = new Date(Date.now() - 5 * 60_000).toISOString();
    expect(detectPortsFromOutput(new Map([['c', record('c', 'vite dev', undefined, vieux)]]))).toEqual([]);
    expect(detectPortsFromOutput(new Map([['d', record('d', 'next dev', undefined, vieux)]]))).toEqual([]);

    // Une trace REELLE reste lue quel que soit l'age du processus.
    expect(
      detectPortsFromOutput(new Map([['e', record('e', 'vite dev', 'Local: http://localhost:4321', vieux)]])),
    ).toEqual([{ port: 4321, processId: 'e' }]);

    // Plain commands with no port signal yield nothing.
    expect(detectPortsFromOutput(new Map([['e', record('e', 'echo hi', 'hi')]]))).toEqual([]);
  });

  it('surfaces a real listening port even when /proc cannot attribute it to a pid (not just 5173)', () => {
    const selfPort = 8080;
    const agentPid = 1;

    /*
     * A dev server on a non-default port whose socket-inode -> pid mapping is missing
     * (gVisor) must STILL be surfaced — else detection falls back to the 5173 guess.
     */
    expect(classifyListeningPort({ port: 3000, pid: undefined, selfPort, agentPid })).toEqual({
      include: true,
      fallbackId: 'port:3000',
    });

    // With a resolved (non-agent) pid, include it with a pid-scoped fallback id.
    expect(classifyListeningPort({ port: 5173, pid: 42, selfPort, agentPid })).toEqual({
      include: true,
      fallbackId: 'pid:42',
    });

    // The agent's own control port and the agent's own pid are never a preview.
    expect(classifyListeningPort({ port: 8080, pid: undefined, selfPort, agentPid }).include).toBe(false);
    expect(classifyListeningPort({ port: 9229, pid: agentPid, selfPort, agentPid }).include).toBe(false);
  });

  it('injects the HMR-safety shim into preview HTML before Vite module scripts (so a broken HMR config still mounts)', () => {
    const html = [
      '<!DOCTYPE html>',
      '<html lang="en">',
      '<head>',
      '  <script type="module" src="/@vite/client"></script>',
      '  <title>App</title>',
      '</head>',
      '<body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body>',
      '</html>',
    ].join('\n');

    const out = injectPreviewHmrShim(html);

    // The shim is present and runs as a classic (non-module) script…
    expect(out).toContain('data-ecode-hmr-shim');
    expect(out).toContain('window.WebSocket');

    // …injected right after <head>, i.e. BEFORE Vite's deferred module scripts.
    expect(out.indexOf('data-ecode-hmr-shim')).toBeLessThan(out.indexOf('/@vite/client'));

    // The original document is preserved.
    expect(out).toContain('<div id="root"></div>');
    expect(out).toContain('/src/main.tsx');

    // Idempotent — a second pass does not double-inject.
    expect(injectPreviewHmrShim(out)).toBe(out);

    // No <head> → left untouched (never mangle a non-standard document).
    expect(injectPreviewHmrShim('<html><body>hi</body></html>')).toBe('<html><body>hi</body></html>');
    expect(injectPreviewHmrShim('')).toBe('');
  });

  it('htmlReferencesAppEntry: true only for a project-source module script, not Vite internals', () => {
    expect(htmlReferencesAppEntry('<script type="module" src="/src/main.tsx"></script>')).toBe(true);
    expect(htmlReferencesAppEntry('<script type="module" src="./src/index.jsx"></script>')).toBe(true);
    expect(htmlReferencesAppEntry('<script type="module" src="src/main.ts"></script>')).toBe(true);

    // Vite's own injected scripts are NOT the app entry.
    expect(htmlReferencesAppEntry('<script type="module" src="/@vite/client"></script>')).toBe(false);
    expect(htmlReferencesAppEntry('<script type="module" src="/@react-refresh"></script>')).toBe(false);
    expect(htmlReferencesAppEntry('<div id="root"></div>')).toBe(false);
  });

  it('ensureViteEntryScript: repairs a generated index.html that dropped its entry <script>', () => {
    // The exact broken shape from prod: #root but no app entry.
    const broken = [
      '<!DOCTYPE html>',
      '<html lang="en"><head><title>Unit Converter</title></head>',
      '<body><div id="root"></div></body></html>',
    ].join('\n');

    const exists = (p: string) => p.endsWith('/src/main.tsx');
    const out = ensureViteEntryScript(broken, '/workspace', exists);

    expect(out).toContain('<script type="module" src="/src/main.tsx" data-ecode-entry-shim></script>');

    // Injected before </body>, and the original document is preserved (ADD, not replace).
    expect(out.indexOf('data-ecode-entry-shim')).toBeLessThan(out.indexOf('</body>'));
    expect(out).toContain('<div id="root"></div>');

    // Idempotent — a second pass does not double-inject.
    expect(ensureViteEntryScript(out, '/workspace', exists)).toBe(out);
  });

  it('ensureViteEntryScript: no-op when an entry is already present, no mount point, or no entry file on disk', () => {
    const withEntry = '<body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body>';
    expect(ensureViteEntryScript(withEntry, '/workspace', () => true)).toBe(withEntry);

    // No SPA mount point → leave a static/multi-page document alone.
    const staticHtml = '<body><h1>Hello</h1></body>';
    expect(ensureViteEntryScript(staticHtml, '/workspace', () => true)).toBe(staticHtml);

    // Mount point but NO entry file exists on disk → do not fabricate a 404 script.
    const noEntryFile = '<body><div id="root"></div></body>';
    expect(ensureViteEntryScript(noEntryFile, '/workspace', () => false)).toBe(noEntryFile);

    expect(ensureViteEntryScript('', '/workspace', () => true)).toBe('');
  });

  it('REGRESSION: the served HTML pipeline always keeps the app entry AND adds our injections (never strips the entry)', () => {
    const root = '/workspace';
    const exists = (p: string) => p.endsWith('/src/main.tsx');

    // Case A — generated index.html MISSING the entry: pipeline repairs it AND adds the HMR shim.
    const broken = '<!DOCTYPE html><html><head><title>App</title></head><body><div id="root"></div></body></html>';
    const servedA = injectPreviewHmrShim(ensureViteEntryScript(broken, root, exists));
    expect(servedA).toContain('src="/src/main.tsx"'); // entry present
    expect(servedA).toContain('data-ecode-hmr-shim'); // our injection present
    expect(servedA).toContain('<div id="root">'); // mount preserved

    // Case B — index.html that ALREADY has the entry: the entry SURVIVES and is not duplicated.
    const withEntry =
      '<!DOCTYPE html><html><head><title>App</title></head>' +
      '<body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>';
    const servedB = injectPreviewHmrShim(ensureViteEntryScript(withEntry, root, exists));
    expect(servedB).toContain('data-ecode-hmr-shim'); // our injection added
    // Exactly ONE entry script — never stripped, never duplicated.
    expect(servedB.match(/src="\/src\/main\.tsx"/g)?.length).toBe(1);
  });

  it('builds preview hosts: loopback first, pod IPv4 next, [::1] last, no internal/IPv6 interface addrs', () => {
    const hosts = buildPreviewHosts({
      lo: [
        { family: 'IPv4', address: '127.0.0.1', internal: true } as never,
        { family: 'IPv6', address: '::1', internal: true } as never,
      ],
      eth0: [
        { family: 'IPv4', address: '10.20.0.10', internal: false } as never,
        { family: 'IPv6', address: 'fe80::1', internal: false } as never,
      ],
    });

    // 127.0.0.1 is the fast path and must be tried first.
    expect(hosts[0]).toBe('127.0.0.1');

    // The pod's routable IPv4 (Vite's `Network:` addr) reaches a `[::]` bind on gVisor.
    expect(hosts).toContain('10.20.0.10');

    // IPv6 loopback is the last resort (no-op on pods without IPv6 loopback).
    expect(hosts[hosts.length - 1]).toBe('[::1]');

    // Interface IPv6 addresses and internal loopbacks are never dialed directly.
    expect(hosts).not.toContain('::1');
    expect(hosts).not.toContain('fe80::1');
  });

  it('preview hosts stay de-duplicated when an interface repeats the loopback address', () => {
    const hosts = buildPreviewHosts({ lo: [{ family: 'IPv4', address: '127.0.0.1', internal: false } as never] });
    expect(hosts.filter((h) => h === '127.0.0.1')).toHaveLength(1);
  });

  it('exposes the /ports endpoint with a well-formed port list', async () => {
    const app = buildWorkspaceAgentApp({ workspaceRoot: root, tokenSecret, workspaceId, commandTimeoutMs: 2_000 });

    const response = await app.inject({
      method: 'GET',
      url: '/ports',
      headers: { authorization: `Bearer ${token}` },
    });

    expect(response.statusCode).toBe(200);

    const body = response.json() as { ports: Array<{ port: number; processId: string }> };
    expect(Array.isArray(body.ports)).toBe(true);

    for (const entry of body.ports) {
      expect(typeof entry.port).toBe('number');
      expect(typeof entry.processId).toBe('string');
    }
  });

  it('blocks abuse command patterns before execution', async () => {
    const app = buildWorkspaceAgentApp({ workspaceRoot: root, tokenSecret, workspaceId });

    const response = await app.inject({
      method: 'POST',
      url: '/commands/run',
      headers: { authorization: `Bearer ${token}` },
      payload: { command: 'nmap', args: ['127.0.0.1'] },
    });
    expect(response.statusCode).toBe(409);
  });

  it('exposes Prometheus-compatible workspace metrics', async () => {
    const app = buildWorkspaceAgentApp({ workspaceRoot: root, tokenSecret, workspaceId });

    const response = await app.inject({
      method: 'GET',
      url: '/metrics',
      headers: { authorization: `Bearer ${token}` },
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('text/plain');
    expect(response.body).toContain('active_workspaces');
    expect(response.body).toContain('terminal_sessions');
  });

  it('streams terminal WebSocket input and command output', async () => {
    const app = buildWorkspaceAgentApp({ workspaceRoot: root, tokenSecret, workspaceId, commandTimeoutMs: 2_000 });
    await app.listen({ host: '127.0.0.1', port: 0 });

    const address = app.server.address();

    if (!address || typeof address === 'string') {
      throw new Error('Workspace agent did not bind to a TCP port');
    }

    const messages: string[] = [];
    const socket = new WebSocket(`ws://127.0.0.1:${address.port}/terminal?token=${encodeURIComponent(token)}`);

    try {
      await new Promise<void>((resolve, reject) => {
        socket.addEventListener('open', () => resolve(), { once: true });
        socket.addEventListener('error', () => reject(new Error('Terminal WebSocket failed to open')), { once: true });
      });

      socket.addEventListener('message', (event) => messages.push(String(event.data)));
      socket.send(`${process.execPath} -e "console.log('terminal-critical-path')"\n`);

      await expect.poll(() => messages.join(''), { timeout: 5_000 }).toContain('terminal-critical-path');
    } finally {
      socket.close();
      await app.close();
    }
  });

  it('localizes terminal-session limit errors from the WebSocket Accept-Language header', async () => {
    const app = buildWorkspaceAgentApp({ workspaceRoot: root, tokenSecret, workspaceId, maxProcesses: 0 });
    await app.listen({ host: '127.0.0.1', port: 0 });

    const address = app.server.address();

    if (!address || typeof address === 'string') {
      throw new Error('Workspace agent did not bind to a TCP port');
    }

    const socket = new WebSocket(`ws://127.0.0.1:${address.port}/terminal?token=${encodeURIComponent(token)}`, {
      headers: { 'accept-language': 'fr-FR' },
    });

    try {
      const frame = await new Promise<string>((resolve, reject) => {
        socket.addEventListener('message', (event) => resolve(String(event.data)), { once: true });
        socket.addEventListener('error', () => reject(new Error('Terminal WebSocket failed to open')), { once: true });
      });
      const event = JSON.parse(frame) as { data?: string };

      expect(event.data).toContain('[erreur du terminal]');
      expect(event.data).toContain('Trop de sessions de terminal sont ouvertes.');
      expect(event.data).not.toContain('Too many terminal sessions');
    } finally {
      socket.close();
      await app.close();
    }
  });

  it('preserves multibyte UTF-8 split across chunk boundaries in /commands/stream', async () => {
    const app = buildWorkspaceAgentApp({ workspaceRoot: root, tokenSecret, workspaceId, commandTimeoutMs: 5_000 });
    await app.listen({ host: '127.0.0.1', port: 0 });

    const address = app.server.address();

    if (!address || typeof address === 'string') {
      throw new Error('Workspace agent did not bind to a TCP port');
    }

    /*
     * Emit a string rich in multibyte UTF-8 (emoji, CJK, accents, box-drawing —
     * the glyphs that pervade npm/Vite/build logs) one BYTE at a time so every
     * multibyte sequence is guaranteed to straddle a stdout chunk boundary. With
     * chunk.toString('utf8') this mangled into U+FFFD; the StringDecoder buffers
     * the incomplete tail and reassembles it intact.
     */
    const marker = '✓ 安装 café ▓▓ 🚀';

    const program = [
      'const s = Buffer.from(process.argv[1], "utf8");',
      'let i = 0;',
      'const tick = () => {',
      '  if (i >= s.length) { process.exit(0); return; }',
      '  process.stdout.write(Buffer.from([s[i++]]), () => setTimeout(tick, 1));',
      '};',
      'tick();',
    ].join('');

    const socket = new WebSocket(`ws://127.0.0.1:${address.port}/commands/stream?token=${encodeURIComponent(token)}`);
    const stdout: string[] = [];

    try {
      await new Promise<void>((resolve, reject) => {
        socket.addEventListener('open', () => resolve(), { once: true });
        socket.addEventListener('error', () => reject(new Error('command-stream WebSocket failed to open')), {
          once: true,
        });
      });

      socket.addEventListener('message', (event) => {
        const frame = JSON.parse(String(event.data)) as { type?: string; data?: string };

        if (frame.type === 'stdout' && typeof frame.data === 'string') {
          stdout.push(frame.data);
        }
      });

      socket.send(
        JSON.stringify({ type: 'hello', payload: { command: process.execPath, args: ['-e', program, marker] } }),
      );

      await expect.poll(() => stdout.join(''), { timeout: 8_000 }).toContain(marker);
      expect(stdout.join('')).not.toContain('�');
    } finally {
      socket.close();
      await app.close();
    }
  });
});
