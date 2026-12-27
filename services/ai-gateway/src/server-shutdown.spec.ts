import { get } from 'node:http';
import type { FastifyInstance } from 'fastify';
import { expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({
  create: vi.fn(),
  app: undefined as FastifyInstance | undefined,
}));
vi.mock('@vibecore/database', () => ({ createDatabaseClient: fixture.create }));
vi.mock('@vibecore/security', () => ({ qualificationConfig: async () => undefined, decryptJson: vi.fn() }));
vi.mock('./app.js', async importOriginal => {
  const original = await importOriginal<typeof import('./app.js')>();
  return {
    ...original,
    buildAiGatewayApp: async () => {
      const app = await original.buildAiGatewayApp({ env: {}, logger: false });
      fixture.app = app;
      const listen = app.listen.bind(app);
      vi.spyOn(app, 'listen').mockImplementation(() => listen({ host: '127.0.0.1', port: 0 }));
      return app;
    },
  };
});

it('drains admitted HTTP before closing both owned SQL pools once across two signals', async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const exited = Promise.withResolvers<void>();
  const events: string[] = [];
  const signals = ['SIGTERM', 'SIGINT', 'uncaughtException', 'unhandledRejection'] as const;
  const original = new Map(signals.map(signal => [signal, process.listeners(signal)]));
  vi.stubEnv('DATABASE_URL', 'fixture');
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 503 })));
  const exit = vi.spyOn(process, 'exit').mockImplementation((() => exited.resolve()) as typeof process.exit);
  fixture.create.mockReturnValueOnce({ $disconnect: async () => { events.push('runs'); } })
    .mockReturnValueOnce({
      providerConfig: { findMany: async () => {
        entered.resolve();
        await release.promise;
        events.push('query');
        return [];
      } },
      $disconnect: async () => { events.push('providers'); },
    });
  try {
    await import('./server.js');
    const address = fixture.app!.server.address();
    if (!address || typeof address === 'string') throw new Error('expected loopback server');
    const response = new Promise<number | undefined>((resolve, reject) => {
      get({ hostname: '127.0.0.1', port: address.port, path: '/providers/health' }, res => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      }).on('error', reject);
    });
    await entered.promise;
    for (const signal of ['SIGTERM', 'SIGINT'] as const) {
      const listener = process.listeners(signal).find(fn => !original.get(signal)!.includes(fn));
      expect(listener).toBeDefined();
      listener!(signal);
    }
    expect(events).toEqual([]);
    release.resolve();
    expect(await response).toBe(200);
    await exited.promise;
    expect(events).toEqual(['query', 'runs', 'providers']);
    expect(exit.mock.calls).toEqual([[0]]);
  } finally {
    release.resolve();
    await fixture.app?.close();
    for (const signal of signals) {
      for (const fn of process.listeners(signal)) {
        if (!original.get(signal)!.includes(fn)) process.removeListener(signal, fn);
      }
    }
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  }
});

it('leaves caller-owned persistence open when an embedded application closes', async () => {
  const { buildAiGatewayApp } = await vi.importActual<typeof import('./app.js')>('./app.js');
  const persistence = { recordRun: vi.fn(), close: vi.fn() };
  const before = fixture.create.mock.calls.length;
  const app = await buildAiGatewayApp({ env: {}, logger: false, agentRunPersistence: persistence });
  await app.ready();
  await app.close();
  expect(fixture.create.mock.calls).toHaveLength(before);
  expect(persistence.close).not.toHaveBeenCalled();
});
