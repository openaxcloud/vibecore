import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { buildApiApp } from './app.js';
import { PrismaApiStore } from './prisma-store.js';
import { PostgresScheduledTaskRepository } from './scheduled-tasks-repository.js';
import { ScheduledTaskService } from './scheduled-tasks.js';

/*
 * Explicit opt-in: an unavailable database fails the run instead of silently skipping.
 * Use only an isolated, migrated local database; no provider or identity mocks.
 */
const enabled = process.env.SCHEDULE_POSTGRES_PROOF === '1';

const taskSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    command: z.string(),
    enabled: z.boolean(),
    nextRunAt: z.string().nullable(),
  })
  .passthrough();
const responseSchema = z
  .object({ code: z.string().optional(), task: taskSchema.optional(), tasks: z.array(taskSchema).optional() })
  .passthrough();

describe.skipIf(!enabled)('scheduled task configuration — real HTTP and PostgreSQL', () => {
  let store: PrismaApiStore;
  let app: Awaited<ReturnType<typeof buildApiApp>>;
  let origin: string;

  const users: string[] = [];
  const organizations: string[] = [];
  const tokens: string[] = [];

  let projectId: string;
  let taskId: string;

  async function request(method: string, path: string, payload?: unknown, actor = 0) {
    const response = await fetch(`${origin}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${tokens[actor]}`,
        ...(payload === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
    return {
      status: response.status,
      body: response.status === 204 ? {} : responseSchema.parse(await response.json()),
    };
  }

  // An opt-in local test must never dispatch another project's queued jobs.
  class FixtureRepository extends PostgresScheduledTaskRepository {
    override async listDueTasks(now: Date, limit: number) {
      return (await super.listDueTasks(now, limit)).filter((task) => task.projectId === projectId);
    }
  }

  async function restart() {
    await app.close();
    await store.prisma.$disconnect();
    store = new PrismaApiStore();
    app = await buildApiApp({ store, scheduledTaskRepository: new FixtureRepository(store.prisma) });
    origin = await app.listen({ host: '127.0.0.1', port: 0 });
  }

  beforeAll(async () => {
    const url = new URL(process.env.DATABASE_URL!);

    if (!['127.0.0.1', 'localhost'].includes(url.hostname) || url.pathname !== '/panel_proof') {
      throw new Error('Use a disposable localhost database named panel_proof');
    }

    expect(process.env.NODE_ENV).toBe('test');
    store = new PrismaApiStore();
    await store.ping();

    for (let index = 0; index < 2; index++) {
      const suffix = randomUUID();

      const user = await store.createUser({
        email: `panel-${suffix}@example.test`,
        name: 'Panel proof',
        passwordHash: 'login-disabled-synthetic-fixture',
      });
      users.push(user.id);

      const org = await store.createOrganization({
        name: 'Panel proof',
        slug: `panel-${suffix}`,
        ownerUserId: user.id,
      });
      organizations.push(org.id);
      tokens.push(randomUUID());
      await store.createSession({ userId: user.id, token: tokens[index], expiresAt: new Date(Date.now() + 3_600_000) });
    }

    const project = await store.createProject({
      organizationId: organizations[0],
      name: 'Original',
      slug: `panel-${randomUUID()}`,
      description: 'Original description',
    });
    projectId = project.id;
    app = await buildApiApp({ store, scheduledTaskRepository: new FixtureRepository(store.prisma) });
    origin = await app.listen({ host: '127.0.0.1', port: 0 });
  });

  afterAll(async () => {
    await app?.close();

    if (store) {
      // Only IDs created by this run; never reset a database or remove shared roles.
      await store.prisma.scheduledTaskRun.deleteMany({ where: { projectId: projectId ?? 'not-created' } });
      await store.prisma.scheduledTask.deleteMany({ where: { projectId: projectId ?? 'not-created' } });
      await store.prisma.project.deleteMany({ where: { id: projectId ?? 'not-created' } });
      await store.prisma.organization.deleteMany({ where: { id: { in: organizations } } });
      await store.prisma.user.deleteMany({ where: { id: { in: users } } });
      await store.prisma.$disconnect();
    }
  });

  const config = {
    name: 'Scheduled proof',
    command: 'printf scheduled-proof',
    cron: '0 0 * * *',
    timezone: 'UTC',
    enabled: false,
  };

  async function readTask() {
    const result = await request('GET', `/projects/${projectId}/scheduled-tasks`);
    expect(result.status).toBe(200);
    expect(result.body.tasks).toHaveLength(1);

    return result.body.tasks![0];
  }

  it('creates a disabled schedule and persists it after reconnect; invalid creation writes nothing', async () => {
    const path = `/projects/${projectId}/scheduled-tasks`;

    for (let attempt = 0; attempt < 2; attempt++) {
      const invalid = await request('POST', path, { ...config, command: '   ' });
      expect(invalid.status).toBe(400);
      expect(invalid.body.code).toBe('SCHEDULED_TASK_NO_COMMAND');
    }

    const created = await request('POST', path, config);
    expect(created.status).toBe(201);
    expect(created.body.task?.id).toBeDefined();
    taskId = created.body.task!.id;
    await restart();
    expect(await readTask()).toMatchObject({ ...config, id: taskId, nextRunAt: null });
  });

  it('rejects a blank deployment command on update without changing any persisted fields', async () => {
    const before = await readTask();

    for (let attempt = 0; attempt < 2; attempt++) {
      const rejected = await request('PATCH', `/projects/${projectId}/scheduled-tasks/${taskId}`, {
        name: 'Rejected rename',
        command: '   ',
      });
      expect(rejected.status).toBe(400);
      expect(rejected.body.code).toBe('SCHEDULED_TASK_NO_COMMAND');
    }
    await restart();
    expect(await readTask()).toEqual(before);
  });

  it('persists edits and repeats, rejects invalid cron/timezone and cross-organization access', async () => {
    const path = `/projects/${projectId}/scheduled-tasks`;
    const patch = { name: 'Changed schedule', command: 'printf changed-proof', cron: '0 12 * * *' };

    for (let attempt = 0; attempt < 2; attempt++) {
      expect((await request('PATCH', `${path}/${taskId}`, patch)).status).toBe(200);
    }

    const before = await readTask();
    expect((await request('GET', path, undefined, 1)).status).toBe(404);
    expect((await request('POST', path, config, 1)).status).toBe(404);
    expect((await request('PATCH', `${path}/${taskId}`, { name: 'Foreign' }, 1)).status).toBe(404);
    expect((await request('DELETE', `${path}/${taskId}`, undefined, 1)).status).toBe(404);
    expect((await request('PATCH', `${path}/${taskId}`, { name: 'Invalid cron', cron: 'invalid' })).status).toBe(400);
    expect(
      (await request('PATCH', `${path}/${taskId}`, { name: 'Invalid timezone', timezone: 'Invalid/Zone' })).status,
    ).toBe(400);
    await restart();
    expect(await readTask()).toEqual(before);
    expect(await readTask()).toMatchObject(patch);
  });

  it('persists enable/disable and preserves the next run when only renaming', async () => {
    const path = `/projects/${projectId}/scheduled-tasks/${taskId}`;
    expect((await request('PATCH', path, { enabled: true })).status).toBe(200);

    const enabledTask = await readTask();
    expect(enabledTask.enabled).toBe(true);
    expect(Date.parse(enabledTask.nextRunAt!)).toBeGreaterThan(Date.now());

    for (let attempt = 0; attempt < 2; attempt++) {
      expect((await request('PATCH', path, { name: 'Renamed while enabled' })).status).toBe(200);
    }
    await restart();
    expect(await readTask()).toMatchObject({
      name: 'Renamed while enabled',
      enabled: true,
      nextRunAt: enabledTask.nextRunAt,
    });
    expect((await request('PATCH', path, { enabled: false })).status).toBe(200);
    await restart();
    expect(await readTask()).toMatchObject({ enabled: false, nextRunAt: null });
    expect(await store.prisma.scheduledTaskRun.count({ where: { taskId } })).toBe(0);
  });

  it('deletes persistently and refuses repeated deletion', async () => {
    const path = `/projects/${projectId}/scheduled-tasks`;
    expect((await request('DELETE', `${path}/${taskId}`)).status).toBe(204);
    await restart();

    const repeated = await request('DELETE', `${path}/${taskId}`);
    expect(repeated.status).toBe(404);
    expect(repeated.body.code).toBe('SCHEDULED_TASK_NOT_FOUND');

    const observed = await request('GET', path);
    expect(observed.status).toBe(200);
    expect(observed.body.tasks).toEqual([]);
    expect(await store.prisma.scheduledTask.count({ where: { projectId } })).toBe(0);
    expect(await store.prisma.scheduledTaskRun.count({ where: { projectId } })).toBe(0);
  });

  it.each([1001, 1798454849644389, Number.MAX_SAFE_INTEGER])(
    'round trips workflow ID %s across enable, pause, retry, reconnect and delete',
    async (workflowId) => {
      const path = `/projects/${projectId}/scheduled-tasks`;
      const payload = { ...config, kind: 'WORKFLOW', command: '', workflowId, enabled: true };
      expect((await request('POST', path, payload, 1)).status).toBe(404);

      const created = await request('POST', path, payload);
      expect(created.status).toBe(201);
      expect(created.body.task).toMatchObject({ workflowId, enabled: true });

      const item = path + '/' + created.body.task!.id;
      await restart();
      expect(await readTask()).toMatchObject({ workflowId, enabled: true });
      expect((await request('DELETE', item, undefined, 1)).status).toBe(404);

      for (let i = 0; i < 2; i++) {
        const paused = await request('PATCH', item, { enabled: false });
        expect(paused.status).toBe(200);
        expect(paused.body.task).toMatchObject({ workflowId, enabled: false, nextRunAt: null });
      }

      await restart();
      expect(await readTask()).toMatchObject({ workflowId, enabled: false, nextRunAt: null });
      expect((await request('DELETE', item)).status).toBe(204);
      expect((await request('DELETE', item)).status).toBe(404);
      expect((await request('GET', path)).body.tasks).toEqual([]);
    },
  );

  it('removes only the matching schedule when the panel deletes a workflow, and rejects stale state', async () => {
    const path = `/projects/${projectId}`;
    const key = 'VIBECORE_WORKFLOWS_STATE';
    const workflowId = 1798454910771971;
    const payload = { ...config, kind: 'WORKFLOW', command: '', workflowId, enabled: true };
    const value = JSON.stringify({ workflows: [{ id: workflowId }] });
    const removed = JSON.stringify({ workflows: [] });

    expect((await request('PUT', path + '/env-vars', { key, value })).status).toBe(200);

    const created = await request('POST', path + '/scheduled-tasks', payload);
    expect(created.status).toBe(201);

    const change = { key, expectedValue: value, value: removed };
    expect((await request('PUT', path + '/env-vars', change, 1)).status).toBe(404);
    expect((await request('PUT', path + '/env-vars', { ...change, expectedValue: '{}' })).status).toBe(409);
    expect(await readTask()).toMatchObject({ workflowId, enabled: true });

    const unrelated = await request('POST', path + '/scheduled-tasks', config);
    expect(unrelated.status).toBe(201);

    const invalid = await request('PUT', path + '/env-vars', { ...change, value: '{' });
    expect(invalid.status).toBe(409);
    expect((await request('GET', path + '/scheduled-tasks')).body.tasks).toHaveLength(2);

    const retries = await Promise.all([
      request('PUT', path + '/env-vars', change),
      request('PUT', path + '/env-vars', change),
    ]);
    expect(retries.map((response) => response.status)).toEqual([200, 200]);
    await restart();
    expect((await readTask()).id).toBe(unrelated.body.task!.id);
    expect((await request('DELETE', path + '/scheduled-tasks/' + unrelated.body.task!.id)).status).toBe(204);
    expect(await store.listProjectEnvVars(projectId)).toContainEqual(expect.objectContaining({ key, value: removed }));
    await store.deleteProjectEnvVar(projectId, key);
  });

  it('rejects concurrent duplicate and stale panel scheduling without arming an orphan', async () => {
    const path = `/projects/${projectId}`;
    const key = 'VIBECORE_WORKFLOWS_STATE';
    const workflowId = 1798454910771971;
    const value = JSON.stringify({ workflows: [{ id: workflowId }] });

    const payload = {
      ...config,
      kind: 'WORKFLOW',
      command: '',
      workflowId,
      enabled: true,
      expectedWorkflowState: value,
    };

    const schedule = () => request('POST', path + '/scheduled-tasks', payload);

    const remove = () =>
      request('PUT', path + '/env-vars', { key, expectedValue: value, value: JSON.stringify({ workflows: [] }) });
    expect((await request('PUT', path + '/env-vars', { key, value })).status).toBe(200);

    const duplicate = await Promise.all([schedule(), schedule()]);
    expect(duplicate.map((r) => r.status).sort()).toEqual([201, 409]);
    expect((await remove()).status).toBe(200);
    expect((await schedule()).status).toBe(409);
    expect((await request('PUT', path + '/env-vars', { key, value })).status).toBe(200);

    const [creation, deletion] = await Promise.all([schedule(), remove()]);
    expect([201, 409]).toContain(creation.status);
    expect(deletion.status).toBe(200);
    expect((await request('GET', path + '/scheduled-tasks')).body.tasks).toEqual([]);
    await store.deleteProjectEnvVar(projectId, key);
  });

  it('runs a local workflow manually and claims a due cron exactly once across two ticks', async () => {
    const key = 'VIBECORE_WORKFLOWS_STATE';
    const workflowId = 1798454910771972;
    const command = 'printf "proof-%s" "completed"';
    const manager = Fastify();
    const dispatched: string[] = [];
    manager.get('/projects/:projectId/runtime-workspaces', async () => []);
    manager.post('/scheduled-jobs/run', async (req) => {
      const job = z
        .object({ command: z.literal(command), projectId: z.literal(projectId), runId: z.string() })
        .parse(req.body);
      dispatched.push(job.runId);

      // Never evaluate a supplied shell string, even on the disposable database.
      const output = execFileSync('/usr/bin/printf', ['proof-%s', 'completed'], { encoding: 'utf8', env: {} });

      return { exitCode: 0, output, timedOut: false, phase: 'Succeeded' };
    });
    vi.stubEnv('WORKSPACE_MANAGER_URL', await manager.listen({ host: '127.0.0.1', port: 0 }));
    vi.stubEnv('WORKSPACE_MANAGER_SHARED_SECRET', undefined);
    vi.stubEnv('SCHEDULED_TASK_RUNTIME', 'pod');

    try {
      await restart();

      const value = JSON.stringify({ workflows: [{ id: workflowId, name: 'Local', tasks: [{ command }] }] });
      const envPath = `/projects/${projectId}/env-vars`;
      const preview = JSON.stringify({ workflows: [{ id: workflowId, tasks: [{ command: 'preview-only' }] }] });
      expect((await request('PUT', envPath, { key, value: preview, scope: 'preview' })).status).toBe(200);
      expect((await request('PUT', envPath, { key, value })).status).toBe(200);

      const path = `/projects/${projectId}/scheduled-tasks`;

      const created = await request('POST', path, {
        ...config,
        kind: 'WORKFLOW',
        command: '',
        workflowId,
        enabled: true,
      });
      expect(created.status).toBe(201);

      const id = created.body.task!.id;
      const item = path + '/' + id;
      expect((await request('POST', item + '/run', undefined, 1)).status).toBe(404);

      const runs = () =>
        store.prisma.scheduledTaskRun.findMany({ where: { taskId: id }, orderBy: { startedAt: 'asc' } });

      const manual = vi.spyOn(ScheduledTaskService.prototype, 'runNow');
      const result = await request('POST', item + '/run');
      const service = manual.mock.contexts[0];
      manual.mockRestore();
      expect(result.status).toBe(202);

      if (!(service instanceof ScheduledTaskService)) {
        throw new Error('Expected the HTTP route to invoke the scheduled task service');
      }

      const finished = async (count: number) => {
        await vi.waitFor(
          async () => {
            const history = await runs();
            expect(history).toHaveLength(count);

            for (const run of history) {
              expect(run).toMatchObject({ status: 'SUCCESS', exitCode: 0 });
              expect(run.logs).toContain('proof-completed');
            }
          },
          { timeout: 10000 },
        );
      };
      await finished(1);
      expect((await request('PATCH', item, { enabled: false })).status).toBe(200);
      expect((await service.tick()).claimed).toBe(0);
      expect((await request('PATCH', item, { enabled: true })).status).toBe(200);
      await store.prisma.scheduledTask.update({ where: { id }, data: { nextRunAt: new Date(Date.now() - 1000) } });

      const claims = await Promise.all([service.tick(), service.tick()]);
      expect(claims.map((r) => r.claimed).sort()).toEqual([0, 1]);
      await finished(2);
      expect((await runs()).map((run) => run.trigger)).toEqual(['manual', 'schedule']);
      expect((await service.tick()).claimed).toBe(0);
      expect((await request('DELETE', item)).status).toBe(204);
      expect((await request('POST', item + '/run')).status).toBe(404);
      expect((await service.tick()).claimed).toBe(0);
      expect(dispatched).toHaveLength(2);
      expect(new Set(dispatched).size).toBe(2);
      await store.deleteProjectEnvVar(projectId, key);
      await store.deleteProjectEnvVar(projectId, key, 'preview');
    } finally {
      vi.unstubAllEnvs();
      await manager.close();
      await restart();
    }
  }, 30000);

  async function legacyTask(enabled: boolean, verify: () => Promise<void>) {
    const created = await request('POST', `/projects/${projectId}/scheduled-tasks`, config);
    expect(created.status).toBe(201);
    taskId = created.body.task!.id;

    // Actual legacy row state, created before update validation existed.
    await store.prisma.scheduledTask.update({
      where: { id: taskId },
      data: { command: '   ', enabled, nextRunAt: enabled ? new Date(Date.now() + 3600000) : null },
    });
    await restart();

    try {
      await verify();
    } finally {
      await store.prisma.scheduledTaskRun.deleteMany({ where: { taskId } });
      await store.prisma.scheduledTask.deleteMany({ where: { id: taskId, projectId } });
    }
  }

  it('disables a legacy enabled blank-command task repeatedly and persists recovery after reconnect', async () => {
    await legacyTask(true, async () => {
      const path = `/projects/${projectId}/scheduled-tasks/${taskId}`;
      const before = await readTask();
      expect((await request('PATCH', path, { enabled: false }, 1)).status).toBe(404);
      expect((await request('PATCH', path, { name: 'Unsafe active rename' })).status).toBe(400);
      await restart();
      expect(await readTask()).toEqual(before);

      for (let attempt = 0; attempt < 2; attempt++) {
        expect((await request('PATCH', path, { enabled: false })).status).toBe(200);
      }
      await restart();
      expect(await readTask()).toMatchObject({ command: '   ', enabled: false, nextRunAt: null });
      expect(await store.prisma.scheduledTaskRun.count({ where: { taskId } })).toBe(0);
    });
  });

  it('allows renaming a disabled legacy task but requires a repaired command before reactivation', async () => {
    await legacyTask(false, async () => {
      const path = `/projects/${projectId}/scheduled-tasks/${taskId}`;

      for (let attempt = 0; attempt < 2; attempt++) {
        expect((await request('PATCH', path, { name: 'Disabled legacy task' })).status).toBe(200);
      }
      await restart();

      const before = await readTask();
      expect(before).toMatchObject({ name: 'Disabled legacy task', command: '   ', enabled: false, nextRunAt: null });

      for (let attempt = 0; attempt < 2; attempt++) {
        const rejected = await request('PATCH', path, { enabled: true });
        expect(rejected.status).toBe(400);
        expect(rejected.body.code).toBe('SCHEDULED_TASK_NO_COMMAND');
        expect((await request('PATCH', path, { command: '', enabled: false })).status).toBe(400);
      }
      await restart();
      expect(await readTask()).toEqual(before);
      expect((await request('PATCH', path, { command: 'printf repaired', enabled: true })).status).toBe(200);
      await restart();

      const repaired = await readTask();
      expect(repaired).toMatchObject({ command: 'printf repaired', enabled: true });
      expect(Date.parse(repaired.nextRunAt!)).toBeGreaterThan(Date.now());
      expect(await store.prisma.scheduledTaskRun.count({ where: { taskId } })).toBe(0);
    });
  });
});
