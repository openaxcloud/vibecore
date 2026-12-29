import { expect, it, vi } from 'vitest';
it('lists only attributable backup phases without implying WAL, retries or recovery', async () => {
  const { buildApiApp } = await import('../app.js');
  const fixture = await import('./test-api-store.js');
  const driver = await import('../database-provisioner.js');
  vi.stubEnv('DB_ROLLBACK_ENABLED', 'true');
  vi.stubEnv('DATABASE_URL', '');
  vi.stubEnv('REDIS_URL', '');

  const store = new fixture.TestApiStore();
  const user = await store.createUser({ email: 'catalog@example.invalid', passwordHash: 'fixture' });
  const org = await store.createOrganization({ name: 'Catalog', slug: 'catalog', ownerUserId: user.id });
  const project = await store.createProject({ organizationId: org.id, name: 'Local', slug: 'local' });
  await store.createSession({ userId: user.id, token: 'local-read', expiresAt: new Date(Date.now() + 60000) });
  await store.upsertSubscription({ organizationId: org.id, planKey: 'team', status: 'ACTIVE' });

  const projectId = project.id,
    environment = 'development';

  const db = await store.createDatabaseInstance({ projectId, organizationId: org.id, environment, retentionDays: 7 });
  await store.updateDatabaseInstance(db.id, { status: 'ACTIVE' });

  const ids = ['pending', 'failed', 'tampered', 'missing', 'older'];

  for (const [n, id] of ids.entries()) {
    store.databaseSnapshots.set(id, {
      id,
      databaseInstanceId: db.id,
      kind: 'manual',
      sizeBytes: 0,
      createdAt: new Date(Date.now() - 1000 * n).toISOString(),
    });
  }

  const forbidden = vi.fn(async (): Promise<never> => {
    throw Error('unexpected write');
  });

  const sourceName = driver.clusterName(projectId);
  const labels = { 'vibecore.ai/project-id': projectId, 'vibecore.ai/org-id': org.id };

  const namespace = 'project-databases',
    apiVersion = 'postgresql.cnpg.io/v1';
  const intent = (snapshotId: string) => ({
    id: 'intent-' + snapshotId,
    projectId,
    environment: 'development' as const,
    organizationId: org.id,
    sourceName,
    sourceUid: 'local-source',
    snapshotId,
    backupName: driver.provenBackupName(projectId, snapshotId, environment),
    instanceId: db.id,
    bindingVersion: 0,
    backupUid: 'local-' + snapshotId,
    nonce: 'private-fixture',
    createdAt: new Date().toISOString(),
  });

  const get = vi.fn(async (kind: string, ns: string, name: string) => {
    if (ns !== namespace) {
      throw Error('outside namespace');
    }

    if (kind === 'Cluster') {
      return { kind, apiVersion, metadata: { namespace, name, labels, uid: 'local-source' }, status: {} };
    }

    const id = ids.find((key) => intent(key).backupName === name);

    if (!id || id === 'missing') {
      return undefined;
    }

    const record = intent(id);

    return {
      kind,
      apiVersion,
      metadata: {
        name,
        namespace,
        uid: id === 'tampered' ? 'different' : record.backupUid,
        labels: { ...labels, 'vibecore.ai/snapshot-id': id },
        annotations: {
          'vibecore.ai/backup-intent-id': record.id,
          'vibecore.ai/backup-intent-nonce': record.nonce,
          'vibecore.ai/source-uid': record.sourceUid,
          'vibecore.ai/database-instance-id': db.id,
          'vibecore.ai/database-binding-version': '0',
          'vibecore.ai/database-environment': environment,
        },
      },
      spec: { cluster: { name: sourceName } },
      status: { phase: id === 'failed' ? 'failed' : 'pending', error: id === 'failed' ? 'private-fixture' : undefined },
    };
  });

  const provider = new driver.CnpgProvisioner(
    { get, apply: forbidden, createBackup: forbidden, delete: forbidden, getSecret: forbidden },
    'local',
    undefined,
    undefined,
    { get: async (_p, _e, id) => intent(id), getContext: forbidden, reserve: forbidden, bindUid: forbidden },
  );

  const app = await buildApiApp({ store, databaseProvisioner: provider, emailProvider: { send: forbidden } });

  try {
    for (const suffix of ['', '/recovery-points']) {
      const r = await app.inject({
        method: 'GET',
        url: '/projects/' + projectId + '/database' + suffix,
        headers: { authorization: 'Bearer local-read' },
      });
      expect(r.statusCode).toBe(200);

      const data = r.json();
      const rows = data.snapshots ?? data.recoveryPoints;
      expect(rows.map((row: { backupPhase?: string }) => row.backupPhase)).toEqual([
        'pending',
        'failed',
        'unknown',
        'unknown',
        'unknown',
      ]);
      expect(data.continuousArchiveVerified).toBe(false);

      for (const row of rows) {
        expect(row).toMatchObject({ restoreManifestVerified: false, retryEvents: null });
      }
      expect(r.body).not.toContain('private-fixture');
      expect(r.body).not.toContain('local-source');
    }
    expect(forbidden).not.toHaveBeenCalled();
    expect(get.mock.calls.some(([, , name]) => name === intent('older').backupName)).toBe(false);
  } finally {
    await app.close();
    vi.unstubAllEnvs();
  }
});
