import { BackupPaused } from '@vibecore/database';
import { afterEach, expect, it, vi } from 'vitest';
import { buildApiApp } from './app.js';
import type { DailyAttemptJournal } from './daily-attempt-journal.js';
import { clusterName, onDemandBackupName, CnpgProvisioner, ManagerK8sPort } from './database-provisioner.js';
import { TestApiStore } from './tests/test-api-store.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function fixture(healthySource = true, dailyAttemptJournal?: DailyAttemptJournal) {
  vi.stubEnv('DB_ROLLBACK_ENABLED', 'true');
  vi.stubEnv('DB_BACKUP_BUCKET', 'fixture');
  vi.stubEnv('WORKSPACE_MANAGER_URL', 'https://manager.invalid');
  vi.stubEnv('INTERNAL_API_SHARED_SECRET', 'fixture');

  const store = new TestApiStore();
  const user = await store.createUser({ email: 'daily@example.invalid', passwordHash: 'disabled-fixture' });
  const org = await store.createOrganization({ name: 'Daily', slug: 'daily', ownerUserId: user.id });
  const project = await store.createProject({ organizationId: org.id, name: 'Daily', slug: 'daily' });

  const db = await store.createDatabaseInstance({
    projectId: project.id,
    organizationId: org.id,
    environment: 'development',
    retentionDays: 28,
  });
  await store.updateDatabaseInstance(db.id, { status: 'ACTIVE' });

  const app = await buildApiApp({
    store,
    dailyAttemptJournal,
    emailProvider: {
      async send() {
        throw Error('unexpected');
      },
    },
  });

  const take = vi.spyOn(CnpgProvisioner.prototype, 'takeSnapshot').mockResolvedValue({ applied: true });

  if (healthySource) {
    vi.spyOn(CnpgProvisioner.prototype, 'dailyBackupSourceUid').mockResolvedValue('fixture-uid');
  }

  const run = async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/internal/database-maintenance',
      headers: { authorization: 'Bearer fixture' },
    });
    expect(response.statusCode).toBe(200);

    return response.json();
  };

  return { store, db, app, take, run, cluster: clusterName(project.id) };
}

it.each(['pending', 'running', 'started', 'unknown', 'failed', null])(
  'does not allocate another daily row while the scheduled backup is %s',
  async (phase) => {
    const f = await fixture();

    try {
      const createdAt = new Date(Date.now() - 72 * 3600000).toISOString();
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => Response.json({ backups: [{ cluster: f.cluster, name: 'primary', phase, createdAt }] })),
      );
      expect(await f.run()).toMatchObject({ blocked: 1, submitted: 0, snapshotted: 0 });
      await f.run();
      expect(await f.store.listDatabaseSnapshots(f.db.id)).toHaveLength(0);
      expect(f.take).not.toHaveBeenCalled();
    } finally {
      await f.app.close();
    }
  },
);
it.each([true, false])('retains a late admission or delivery failure without replay (%s)', async (paused) => {
  const f = await fixture();

  try {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ backups: [] })),
    );
    f.take.mockRejectedValueOnce(paused ? new BackupPaused() : new Error('lost ack'));
    expect(await f.run()).toMatchObject({ blocked: 1, submitted: 0, snapshotted: 0 });

    const [initial] = await f.store.listDatabaseSnapshots(f.db.id);
    expect(initial.id).toBeTruthy();
    await f.run();
    expect(await f.store.listDatabaseSnapshots(f.db.id)).toEqual([initial]);
    expect(f.take).toHaveBeenCalledTimes(1);
  } finally {
    await f.app.close();
  }
});

it('serializes simultaneous daily requests and a replay while allowing unrelated clusters', async () => {
  const f = await fixture();

  try {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          backups: [{ cluster: 'other', name: 'primary', phase: 'pending', createdAt: new Date().toISOString() }],
        }),
      ),
    );
    await Promise.all([f.run(), f.run()]);
    await f.run();
    expect(await f.store.listDatabaseSnapshots(f.db.id)).toHaveLength(1);
    expect(f.take).toHaveBeenCalledTimes(1);
  } finally {
    await f.app.close();
  }
});
it('refuses unconfirmed inventory and still returns maintenance status', async () => {
  const f = await fixture();

  try {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(null, { status: 503 })),
    );
    expect((await f.run()).snapshotted).toBe(0);
    expect(await f.store.listDatabaseSnapshots(f.db.id)).toHaveLength(0);
  } finally {
    await f.app.close();
  }
});

it.each([
  ['absent', 24, 0, false],
  ['failed', 1, 0, false],
  ['failed', 8, 0, true],
  ['failed', 8, 1, false],
  ['completed', 8, 1, true],
] as const)('checks previous %s at %i hours with %i earlier failure(s)', async (phase, age, prior, allowed) => {
  const f = await fixture();

  try {
    const backups: Record<string, string>[] = [];

    for (let i = 0; i <= prior; i++) {
      const row = await f.store.createDatabaseSnapshot({ databaseInstanceId: f.db.id, kind: 'auto' });
      const createdAt = new Date(Date.now() - (48 + i * 24) * 3600000).toISOString();
      f.store.databaseSnapshots.set(row.id, { ...row, createdAt });

      if (phase !== 'absent') {
        backups.push({
          cluster: f.cluster,
          name: onDemandBackupName(f.db.projectId, row.id, f.db.environment),
          phase: i ? 'failed' : phase,
          createdAt,
          stoppedAt: new Date(Date.now() - (age + i * 24) * 3600000).toISOString(),
        });
      }
    }
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ backups })),
    );
    expect(await f.run()).toMatchObject({ snapshotted: 0, submitted: Number(allowed) });
    expect(f.take).toHaveBeenCalledTimes(Number(allowed));
  } finally {
    await f.app.close();
  }
});

it('surfaces a rejected schedule deletion and attempts the remaining existing teardown steps', async () => {
  const methods: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      methods.push(url);
      return new Response(null, { status: url.includes('ScheduledBackup') ? 403 : 200 });
    }),
  );

  const p = new CnpgProvisioner(new ManagerK8sPort('https://manager.invalid'), 'fixture');
  await expect(p.teardown({ projectId: 'p' })).rejects.toThrow('ScheduledBackup');
  expect(methods).toHaveLength(6);
});

it.each(['False', 'Unknown', undefined])('withholds the daily reservation when WAL archiving is %s', async (status) => {
  const f = await fixture(false);

  try {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        Response.json(
          String(url).includes('/databases/resource?')
            ? {
                apiVersion: 'postgresql.cnpg.io/v1',
                kind: 'Cluster',
                metadata: {
                  name: f.cluster,
                  namespace: 'project-databases',
                  uid: 'fixture-uid',
                  labels: { 'vibecore.ai/project-id': f.db.projectId, 'vibecore.ai/org-id': f.db.organizationId },
                },
                status: {
                  conditions: [
                    { type: 'Ready', status: 'True' },
                    { type: 'ContinuousArchiving', status },
                  ],
                },
              }
            : { backups: [] },
        ),
      ),
    );
    expect(await f.run()).toMatchObject({ blocked: 1, submitted: 0 });
    expect(await f.store.listDatabaseSnapshots(f.db.id)).toHaveLength(0);
    expect(f.take).not.toHaveBeenCalled();
  } finally {
    await f.app.close();
  }
});

it('isolates an unhealthy database and admits it once after recovery', async () => {
  const f = await fixture(false);

  try {
    const second = await f.store.createProject({ organizationId: f.db.organizationId, name: 'Second', slug: 'second' });

    const db2 = await f.store.createDatabaseInstance({
      organizationId: f.db.organizationId,
      projectId: second.id,
      environment: 'development',
      retentionDays: 28,
    });
    await f.store.updateDatabaseInstance(db2.id, { status: 'ACTIVE' });

    let recovered = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const name = new URL(url).searchParams.get('name');

        if (!name) {
          return Response.json({ backups: [] });
        }

        const db = name === f.cluster ? f.db : db2;

        return Response.json({
          apiVersion: 'postgresql.cnpg.io/v1',
          kind: 'Cluster',
          metadata: {
            name,
            namespace: 'project-databases',
            uid: 'uid-' + db.id,
            labels: { 'vibecore.ai/project-id': db.projectId, 'vibecore.ai/org-id': db.organizationId },
          },
          status: {
            conditions: [
              { type: 'Ready', status: 'True' },
              { type: 'ContinuousArchiving', status: db === db2 || recovered ? 'True' : 'False' },
            ],
          },
        });
      }),
    );
    expect(await f.run()).toMatchObject({ submitted: 1, blocked: 1 });
    expect(await f.store.listDatabaseSnapshots(f.db.id)).toHaveLength(0);
    expect(await f.store.listDatabaseSnapshots(db2.id)).toHaveLength(1);
    recovered = true;
    expect(await f.run()).toMatchObject({ submitted: 1, blocked: 1 });
    expect(await f.store.listDatabaseSnapshots(f.db.id)).toHaveLength(1);
    expect(await f.run()).toMatchObject({ submitted: 0, blocked: 2 });
    expect(f.take).toHaveBeenCalledTimes(2);
  } finally {
    await f.app.close();
  }
});
it('retains an unconfirmed late reservation even after WAL recovers next day', async () => {
  const f = await fixture();

  try {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ backups: [] })),
    );
    f.take.mockRejectedValueOnce(new Error('late source refusal'));
    expect(await f.run()).toMatchObject({ blocked: 1, submitted: 0 });

    const [row] = await f.store.listDatabaseSnapshots(f.db.id);
    f.store.databaseSnapshots.set(row.id, { ...row, createdAt: new Date(Date.now() - 48 * 3600000).toISOString() });
    expect(await f.run()).toMatchObject({ blocked: 1, submitted: 0 });
    expect(f.take).toHaveBeenCalledTimes(1);
    expect(await f.store.listDatabaseSnapshots(f.db.id)).toHaveLength(1);
  } finally {
    await f.app.close();
  }
});

it('holds a qualified request if its claim acknowledgement is missing', async () => {
  const claim = vi.fn().mockResolvedValue(undefined);

  const f = await fixture(true, {
    claim,
    observed: vi.fn(),
    refuse: vi.fn(),
    complete: vi.fn(),
  });

  try {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ backups: [], complete: true })),
    );
    expect(await f.run()).toMatchObject({ submitted: 0, blocked: 1 });
    expect(await f.store.listDatabaseSnapshots(f.db.id)).toHaveLength(0);
    expect(claim).toHaveBeenCalledTimes(1);
    expect(f.take).not.toHaveBeenCalled();
  } finally {
    await f.app.close();
  }
});
