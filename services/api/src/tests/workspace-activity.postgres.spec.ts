import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { it, expect, vi } from 'vitest';

// Run against a migrated disposable localhost database with WORKSPACE_ACTIVITY_POSTGRES_PROOF=1.
it.skipIf(process.env.WORKSPACE_ACTIVITY_POSTGRES_PROOF !== '1')(
  'separates passive HTTP probes from live activity at the PostgreSQL idle cutoff',
  async () => {
    const url = new URL(process.env.DATABASE_URL!);
    expect([url.hostname, url.pathname, process.env.NODE_ENV]).toEqual([
      '127.0.0.1',
      '/workspace_activity_proof',
      'test',
    ]);

    // Load both service entry points only in the opt-in PostgreSQL run.
    const { buildWorkspaceManagerApp } = await import('../../../workspace-manager/src/app.js');
    const managerModule = await import('../../../workspace-manager/src/manager.js');
    const runtimeDb = await import('../../../workspace-manager/src/prisma-store.js');
    const { buildApiApp } = await import('../app.js');
    const apiDb = await import('../prisma-store.js');
    const store = new apiDb.PrismaApiStore();
    const db = store.prisma;
    const names = new Map<string, string>();
    const removed: string[] = [];
    const secret = randomUUID();
    const previewKey = randomUUID();
    const token = randomUUID();
    const suffix = randomUUID();
    const idle = new Date(Date.now() - 31 * 60_000);
    const endpoint = { host: '127.0.0.1', port: 0 };
    const agent = Fastify();
    const control = { headers: { authorization: 'Bearer ' + secret } };
    const session = { headers: { authorization: 'Bearer ' + token } };
    const pods = new Set<string>();

    class Fixtures extends runtimeDb.PrismaWorkspaceStore {
      override async listNonDeleted() {
        return (await super.listNonDeleted()).filter((row) => names.has(row.id));
      }
    }

    const runtime = new Fixtures(db);

    const manager = new managerModule.WorkspaceManager(
      runtime,
      {
        apply: async (obj) => obj,
        get: async () => undefined,
        listByLabel: async () => [],
        scale: vi.fn().mockResolvedValue(undefined),
        annotate: vi.fn().mockResolvedValue(undefined),
        async *streamPodLogs() {
          yield 'local';
        },
        getPod: async (namespace, name) =>
          pods.has(name) ? { apiVersion: 'v1', kind: 'Pod', metadata: { namespace, name } } : undefined,
        delete: async (kind, _ns, name) => {
          removed.push(kind + ':' + name);
          pods.delete(name);
        },
      },
      { publish: vi.fn().mockResolvedValue(undefined) },
      randomUUID(),
    );

    const touches = vi.spyOn(manager, 'touch');
    const server = buildWorkspaceManagerApp(manager);

    const user = await store.createUser({
      email: suffix + '@example.test',
      name: 'Activity',
      passwordHash: 'disabled',
    });

    const org = await store.createOrganization({ name: 'Activity', slug: 'test-' + suffix, ownerUserId: user.id });
    const project = await store.createProject({ organizationId: org.id, name: 'Activity', slug: 'project-' + suffix });
    await store.createSession({ userId: user.id, token, expiresAt: new Date(Date.now() + 3600000) });
    vi.stubEnv('WORKSPACE_MANAGER_SHARED_SECRET', secret);
    vi.stubEnv('PREVIEW_PROXY_SHARED_SECRET', previewKey);
    vi.stubEnv('WORKSPACE_AGENT_BUSY_PROBE_TIMEOUT_MS', '2000');
    vi.stubEnv('WORKSPACE_MANAGER_URL', await server.listen(endpoint));
    vi.stubEnv('WORKSPACE_IDLE_STOP_MINUTES', undefined);

    const hits: string[] = [];
    agent.get('/:id/busy', async (req, reply) => {
      const { id } = req.params as { id: string };
      const name = names.get(id);

      if (name === 'unavailable') {
        return reply.code(503).send({});
      }

      if (name === 'race') {
        await manager.touch(id);
      }

      return { busy: name === 'install', buildCount: name === 'install' ? 1 : 0 };
    });
    agent.get('/:id/*', async (req, reply) => {
      if (!req.headers.authorization) {
        return reply.code(401).send({});
      }

      const path = (req.params as { '*': string })['*'];
      hits.push(path);

      if (path === 'files/read') {
        return { content: 'fixture' };
      }

      if (path === 'ports') {
        return { ports: [{ port: 5173, processId: 'dev' }] };
      }

      if (path === 'processes') {
        return { processes: [] };
      }

      return { ok: true };
    });
    vi.stubEnv('WORKSPACE_AGENT_URL_TEMPLATE', (await agent.listen(endpoint)) + '/{workspaceId}');

    const api = await buildApiApp({ store, loggerStream: { write: vi.fn() } });
    const origin = await api.listen(endpoint);

    try {
      for (const name of [
        'health',
        'resources',
        'ports',
        'processes',
        'status',
        'file',
        'heartbeat',
        'preview',
        'install',
        'unavailable',
        'race',
        'normal',
      ]) {
        const ws = await store.createWorkspace({ projectId: project.id, name, runtimeMode: 'remote-kubernetes' });
        const id = ws.id;
        names.set(id, name);
        pods.add('pod-' + id);
        await db.workspace.update({ where: { id }, data: { status: 'RUNNING', updatedAt: idle } });
        await db.workspaceRuntime.create({
          data: {
            id,
            orgId: org.id,
            projectId: project.id,
            plan: 'free',
            status: 'RUNNING',
            pvcName: 'pvc-' + id,
            podName: 'pod-' + id,
            serviceName: 'service-' + id,
            agentTokenSecretName: 'fixture',
            createdAt: idle,
            lastActiveAt: idle,
            ...(name === 'processes'
              ? {}
              : { admissionGeneration: randomUUID(), admissionState: 'ACTIVE', admissionReservedAt: idle }),
          },
        });

        const path = origin + '/api/runtime/workspaces/' + id;

        if (name === 'file') {
          const headers = { ...session.headers, 'x-workspace-activity': 'observe' };
          expect((await fetch(path + '/files/read?path=README.md', { headers })).status).toBe(200);
        } else if (name === 'heartbeat') {
          expect((await fetch(path + '/touch', { ...session, method: 'POST' })).status).toBe(204);
        } else if (name === 'preview') {
          expect(
            (
              await fetch(process.env.WORKSPACE_MANAGER_URL + '/internal/workspaces/' + id + '/agent?orgId=' + org.id, {
                headers: { authorization: 'Bearer ' + previewKey },
              })
            ).status,
          ).toBe(200);
        } else if (name === 'normal') {
          expect(
            (await fetch(process.env.WORKSPACE_MANAGER_URL + '/workspaces/' + id + '/agent-token', control)).status,
          ).toBe(200);
        } else if (['health', 'resources', 'ports', 'processes', 'status'].includes(name)) {
          const target = name === 'health' ? origin + '/workspaces/' + id : path + '/' + name;

          for (let i = 0; i < 2; i++) {
            expect((await fetch(target, session)).status, name).toBe(200);
          }
        }
      }
      await Promise.all(touches.mock.results.map((result) => result.value));
      expect(hits).toEqual(expect.arrayContaining(['health', 'resources', 'ports', 'preview/5173/', 'processes']));

      const active = ['file', 'heartbeat', 'normal', 'preview'];

      const observed = async () =>
        (await runtime.listNonDeleted())
          .filter((row) => row.lastActiveAt !== idle.toISOString())
          .map((row) => names.get(row.id))
          .sort();
      expect.soft(await observed()).toEqual(active);
      expect(
        (await fetch(process.env.WORKSPACE_MANAGER_URL + '/workspaces/gc', { ...control, method: 'POST' })).status,
      ).toBe(200);

      const stopped = ['health', 'resources', 'ports', 'processes', 'status'];
      const rows = await runtime.listNonDeleted();
      expect(
        rows
          .filter((row) => row.status === 'STOPPED')
          .map((row) => names.get(row.id))
          .sort(),
      ).toEqual(stopped.sort());
      expect(rows.filter((row) => row.status === 'RUNNING')).toHaveLength(7);
      expect(removed.sort()).toEqual(
        rows
          .filter((row) => row.status === 'STOPPED')
          .map((row) => 'Pod:' + row.podName)
          .sort(),
      );

      // Polling after a natural stop must not turn the next connection failure into a wake.
      const asleep = rows.find((row) => names.get(row.id) === 'resources')!;
      const wake = vi.spyOn(store, 'compareWorkspaceWakeFence');
      await agent.close();

      const response = await fetch(origin + '/api/runtime/workspaces/' + asleep.id + '/resources', session);
      expect(response.status).toBe(503);
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(wake).not.toHaveBeenCalled();
      expect((await runtime.get(asleep.id))?.status).toBe('STOPPED');
    } finally {
      await Promise.all([api.close(), server.close(), agent.close()]);
      vi.unstubAllEnvs();
      await db.workspaceRuntime.deleteMany({ where: { id: { in: [...names.keys()] } } });
      await db.project.delete({ where: { id: project.id } });
      await db.organization.delete({ where: { id: org.id } });
      await db.user.delete({ where: { id: user.id } });
      await db.$disconnect();
    }
  },
);
