import Fastify from 'fastify';
import { expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({ disconnect: vi.fn(), app: undefined as ReturnType<typeof Fastify> | undefined }));
vi.mock('@vibecore/database', () => ({ createDatabaseClient: () => ({ $disconnect: fixture.disconnect }) }));
vi.mock('@vibecore/k8s-client', () => ({ KubectlWorkspaceK8sClient: class {} }));
vi.mock('./manager.js', () => ({ JsonWorkspaceStore: class {}, StructuredLogEventBus: class {}, WorkspaceManager: class {} }));
vi.mock('./prisma-store.js', () => ({ PrismaWorkspaceStore: class {} }));
vi.mock('./app.js', () => ({ buildWorkspaceManagerApp: () => fixture.app }));

it('finishes an admitted request before releasing the owned pool on termination', async () => {
  const app = Fastify();
  fixture.app = app;
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  const order: string[] = [];
  app.get('/ordinary', async () => {
    entered.resolve();
    await release.promise;
    order.push('request');
    return { ok: true };
  });
  app.addHook('onClose', async () => closed.resolve());
  fixture.disconnect.mockImplementation(async () => { order.push('disconnect'); });
  // Injection exercises Fastify's request lifecycle without opening a TCP port.
  vi.spyOn(app, 'listen').mockImplementation(async () => { await app.ready(); return ''; });
  vi.stubEnv('WORKSPACE_AGENT_TOKEN_SECRET', 'fixture');
  vi.stubEnv('WORKSPACE_MANAGER_STORE', 'prisma');
  vi.stubEnv('DATABASE_URL', 'fixture');
  const existing = process.listeners('SIGTERM');
  try {
    await import('./server.js');
    const request = app.inject({ method: 'GET', url: '/ordinary' }).then(response => response);
    await entered.promise;
    const sigterm = process.listeners('SIGTERM').filter(fn => !existing.includes(fn));
    expect(sigterm).toHaveLength(1);
    sigterm[0]('SIGTERM');
    sigterm[0]('SIGTERM');
    expect(fixture.disconnect).not.toHaveBeenCalled();
    release.resolve();
    expect((await request).statusCode).toBe(200);
    await closed.promise;
    expect(order).toEqual(['request', 'disconnect']);
    expect(process.listeners('SIGTERM')).toEqual(existing);
  } finally {
    release.resolve();
    await app.close();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  }
});
