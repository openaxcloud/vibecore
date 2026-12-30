import Fastify from 'fastify';
import { afterEach, expect, it, vi } from 'vitest';
import { PrismaApiStore } from './prisma-store.js';

const db = vi.hoisted(() => ({
  main: vi.fn(async (): Promise<void> => undefined),
  lock: vi.fn(async (): Promise<void> => undefined),
  factory: vi.fn(),
}));
vi.mock('@vibecore/database', () => ({ createDatabaseClient: db.factory, Prisma: {} }));
vi.mock('@vibecore/security', () => ({ qualificationConfig: async () => undefined }));
vi.mock('./telemetry.js', () => ({ startOpenTelemetry: vi.fn() }));
vi.mock('./private-git-supervisor.js', () => ({ privateGitSupervisor: vi.fn() }));

function gate() {
  let open!: () => void;

  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });

  return { wait, open };
}

const signals = ['SIGTERM', 'SIGINT'] as const;
const original = signals.map((signal) => process.listeners(signal));

function added(signal: (typeof signals)[number]) {
  return process.listeners(signal).filter((fn) => !original[signals.indexOf(signal)].includes(fn));
}

afterEach(() => {
  for (const signal of signals) {
    for (const fn of added(signal)) {
      process.off(signal, fn);
    }
  }
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.resetModules();
  vi.clearAllMocks();
});

it.each(['success', 'request', 'hook', 'disconnect', 'unused', 'keepalive'] as const)(
  'drains HTTP before disconnecting once (%s)',
  async (mode) => {
    vi.stubEnv('API_HOST', '127.0.0.1');
    vi.stubEnv('API_PORT', '0');
    vi.stubEnv('PRIVATE_GIT_SUPERVISOR_ENABLED', '0');
    vi.stubEnv('VIBECORE_QUALIFICATION_ROLE', '');

    const entered = gate();
    const release = gate();
    const disconnect = gate();
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    db.main.mockImplementationOnce(async () => {
      if (mode === 'disconnect') {
        throw new Error('disconnect');
      }
    });
    db.lock.mockImplementation(() => disconnect.wait);
    db.factory.mockImplementation((options?: { poolMax: number }) =>
      options
        ? {
            $transaction: (fn: (tx: unknown) => Promise<unknown>) => fn({ $executeRawUnsafe: async () => 1 }),
            $disconnect: db.lock,
          }
        : { $disconnect: db.main },
    );

    const store = new PrismaApiStore();
    const app = Fastify();
    const close = vi.spyOn(app, 'close');

    const handler = async () => {
      entered.open();
      await release.wait;

      if (mode === 'request') {
        throw new Error('request');
      }

      return 'complete';
    };
    app.get('/', () => (mode === 'unused' ? handler() : store.withSerializedMutation('test', handler)));

    if (mode === 'hook') {
      app.addHook('onClose', async () => {
        throw new Error('hook');
      });
    }

    vi.doMock('./app.js', () => ({ buildApiApp: async () => app, createDefaultStore: () => store }));

    try {
      await import('./server.js');

      const request = fetch(
        app.listeningOrigin + '/',
        mode === 'keepalive' ? {} : { headers: { connection: 'close' } },
      );
      await entered.wait;

      const [term] = added('SIGTERM');
      const [interrupt] = added('SIGINT');
      expect(term).toBeTypeOf('function');
      term('SIGTERM');
      term('SIGTERM');
      interrupt('SIGINT');
      await vi.waitFor(() => expect(app.server.listening).toBe(false));
      expect(close).toHaveBeenCalledTimes(1);
      expect(db.main).not.toHaveBeenCalled();
      expect(db.lock).not.toHaveBeenCalled();
      expect(exit).not.toHaveBeenCalled();
      release.open();

      const response = await request;
      expect(response.status).toBe(mode === 'request' ? 500 : 200);

      if (response.ok) {
        expect(await response.text()).toBe('complete');
      }

      await vi.waitFor(() => expect(db.main).toHaveBeenCalledTimes(1), { timeout: 10000 });

      if (mode !== 'unused') {
        expect(db.lock).toHaveBeenCalledTimes(1);
        expect(exit).not.toHaveBeenCalled();
        disconnect.open();
      }

      await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(mode === 'hook' || mode === 'disconnect' ? 1 : 0));
      expect(exit).toHaveBeenCalledTimes(1);
      expect(db.factory).toHaveBeenCalledTimes(mode === 'unused' ? 1 : 2);
      expect(db.lock).toHaveBeenCalledTimes(mode === 'unused' ? 0 : 1);
    } finally {
      release.open();
      disconnect.open();

      if (app.server.listening) {
        await app.close().catch(() => undefined);
      }
    }
  },
  15000,
);
