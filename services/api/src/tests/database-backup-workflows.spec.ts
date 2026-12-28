import { inspectPublishMigrationWork, publishMigrationOwner } from '../database-migration-work-link.js';
/** Real PostgreSQL journal + real loopback manager HTTP; CNPG resources are controlled metadata only. */
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createDatabaseClient, type DatabaseClient } from '@vibecore/database';
import type { K8sObject, WorkspaceK8sClient } from '@vibecore/k8s-client';
import { Client } from 'pg';
import { encryptJson } from '@vibecore/security';
import { PrismaRestoreWorkAdmission } from '../database-restore-work-admission.js';
import { PrismaDatabaseRestoreRepository } from '../database-restore-repository.js';
import { admitDatabaseWrite } from '../database-write-admission.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildWorkspaceManagerApp } from '../../../workspace-manager/src/app.js';
import { WorkspaceManager } from '../../../workspace-manager/src/manager.js';
import { PrismaWorkspaceStore } from '../../../workspace-manager/src/prisma-store.js';
import { PrismaDatabaseBackupProvenanceRepository } from '../database-backup-provenance.js';
import {
  buildClusterManifest,
  clusterName,
  onDemandBackupName,
  provenBackupName,
  resolveDefaultDatabaseProvisioner,
  type DatabaseEnvironment,
} from '../database-provisioner.js';
import { createPostgresMigrationApplier } from '../db-migration-applier.js';
import { runPublishMigration } from '../db-migration-execution.js';
import { PrismaApiStore } from '../prisma-store.js';

const url = process.env.RESTORE_TEST_DATABASE_URL;
const run = url ? describe : describe.skip;
run('current backup workflows with durable local provenance and controlled CNPG HTTP metadata', () => {
  let prisma: DatabaseClient;
  let store: PrismaApiStore;
  let app: ReturnType<typeof buildWorkspaceManagerApp>;
  let admin: Client;
  let origin: string;
  let created = 0;
  let createAttempts = 0;
  let loseNextAcknowledgement = false;

  const organizations: string[] = [];
  const schemas: string[] = [];
  const resources = new Map<string, K8sObject>();

  const denied = async (): Promise<never> => {
    throw new Error('UNEXPECTED_RESOURCE_OPERATION');
  };

  const key = (kind: string, name: string) => `${kind}:${name}`;

  const k8s: WorkspaceK8sClient = {
    apply: denied,
    delete: denied,
    scale: denied,
    annotate: denied,
    listByLabel: denied,
    getPod: denied,
    async *streamPodLogs() {
      throw new Error('UNEXPECTED_RESOURCE_OPERATION');
    },
    async get(kind, namespace, name) {
      expect(namespace).toBe('project-databases');
      expect(['Cluster', 'Backup']).toContain(kind);

      const resource = resources.get(key(kind, name));

      return resource ? structuredClone(resource) : undefined;
    },
    async createResource(object) {
      createAttempts += 1;
      expect(object.kind).toBe('Backup');

      const name = key(object.kind, object.metadata.name);

      if (resources.has(name)) {
        throw new Error('AlreadyExists');
      }

      const resource = {
        ...structuredClone(object),
        metadata: { ...object.metadata, uid: randomUUID() },
        status: { phase: 'completed' },
      };
      resources.set(name, resource);
      created += 1;

      if (loseNextAcknowledgement) {
        loseNextAcknowledgement = false;
        throw new Error('Synthetic acknowledgement loss after create');
      }

      return structuredClone(resource);
    },
  };
  beforeAll(async () => {
    const endpoint = new URL(url!);

    if (
      endpoint.hostname !== '127.0.0.1' ||
      !endpoint.port ||
      endpoint.port === '55439' ||
      !(endpoint.pathname === '/backup_provenance_proof' || /^\/vibecore_restore_ci_[a-f0-9]+$/.test(endpoint.pathname))
    ) {
      throw new Error('Disposable loopback database required');
    }

    vi.stubEnv('DATABASE_URL', url);
    vi.stubEnv('DB_ROLLBACK_ENABLED', 'true');
    vi.stubEnv('DB_BACKUP_BUCKET', 'local-metadata-fixture-not-a-cloud-bucket');
    vi.stubEnv('WORKSPACE_MANAGER_SHARED_SECRET', 'local-backup-http-fixture');
    vi.stubEnv('REDIS_URL', '');
    prisma = createDatabaseClient({ poolMax: 3 });
    store = new PrismaApiStore(prisma);
    admin = new Client({ connectionString: url });
    await admin.connect();
    app = buildWorkspaceManagerApp(
      new WorkspaceManager(new PrismaWorkspaceStore(prisma), k8s, { publish: async () => {} }, 'local-fixture'),
    );
    origin = await app.listen({ host: '127.0.0.1', port: 0 });
    vi.stubEnv('WORKSPACE_MANAGER_URL', origin);

    const fetchOriginal = globalThis.fetch;
    vi.stubGlobal(
      'fetch',
      (input: Parameters<typeof globalThis.fetch>[0], init?: Parameters<typeof globalThis.fetch>[1]) => {
        const target = new URL(input instanceof Request ? input.url : String(input));

        if (target.origin !== origin) {
          throw new Error('EXTERNAL_HTTP_FORBIDDEN');
        }

        return fetchOriginal(input, init);
      },
    );
  });
  afterAll(async () => {
    try {
      await app?.close();

      for (const schema of schemas) {
        await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      }

      if (prisma) {
        await prisma.databaseRestoreAdmittedWork.deleteMany({ where: { organizationId: { in: organizations } } });
        await prisma.organization.deleteMany({ where: { id: { in: organizations } } });
      }
    } finally {
      await admin?.end();
      await prisma?.$disconnect();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  async function seed() {
    const organization = await prisma.organization.create({
      data: { name: 'Local backup compatibility', slug: randomUUID() },
    });
    organizations.push(organization.id);

    const project = await prisma.project.create({
      data: { organizationId: organization.id, name: 'Backup compatibility', slug: randomUUID() },
    });

    for (const environment of ['development', 'production'] as const) {
      await prisma.databaseInstance.create({
        data: { projectId: project.id, organizationId: organization.id, environment, status: 'ACTIVE' },
      });

      const manifest = buildClusterManifest({
        projectId: project.id,
        organizationId: organization.id,
        environment,
        retentionDays: 7,
        backupBucket: 'local-fixture',
      });
      resources.set(key('Cluster', manifest.metadata.name), {
        ...manifest,
        metadata: { ...manifest.metadata, uid: randomUUID() },
      });
    }

    return { project, organization };
  }
  it('fences two competing daily claims, legacy intent insertion and pruning in a disposable schema', async () => {
    const schema = 'qa_daily_fence_' + randomUUID().replaceAll('-', '');
    const clients = [new Client({ connectionString: url }), new Client({ connectionString: url })];
    const dir = new URL('../../../../scripts/qa/cnpg-daily-admission/', import.meta.url);
    const ticket = randomUUID();
    const next = randomUUID();
    const intent = `INSERT INTO "DatabaseBackupProvenance" VALUES ('s','one','p','o','development',0,'uid')`;

    const claim = `UPDATE "DailyBackupAttempt" SET phase='CLAIMED',attempt=attempt+1,ticket=$1
      WHERE "snapshotId"='s' AND attempt=1 AND phase='REFUSED_BEFORE_INTENT' RETURNING attempt`;

    try {
      await admin.query(`CREATE SCHEMA "${schema}"`);
      schemas.push(schema);

      for (const client of clients) {
        await client.connect();
        await client.query(`SET search_path TO "${schema}"`);
      }

      const [a, b] = clients;
      await a.query("SET vibecore.synthetic_daily_bench = 'on'");

      for (const file of ['bench/fixture.sql', 'bench/up.sql']) {
        await a.query(await readFile(new URL(file, dir), 'utf8'));
      }
      // An old writer has committed only the snapshot: neither submission nor failure is known.
      await a.query(`INSERT INTO "DatabaseSnapshot" VALUES ('legacy','other','auto')`);
      await expect(a.query(await readFile(new URL('bench/down.sql', dir), 'utf8'))).rejects.toThrow(
        'DAILY_ATTEMPTS_REQUIRE_RETENTION',
      );
      await a.query('ROLLBACK');
      expect((await b.query(`DELETE FROM "DatabaseSnapshot" WHERE id='legacy'`)).rowCount).toBe(0);
      await expect(b.query(`INSERT INTO "DatabaseSnapshot" VALUES ('replacement','other','auto')`)).rejects.toThrow(
        'DAILY_ATTEMPT_HELD',
      );
      await a.query('BEGIN');
      await a.query(`INSERT INTO "DatabaseSnapshot" VALUES ('s','one','auto')`);
      await a.query(
        `INSERT INTO "DailyBackupAttempt" ("snapshotId","instanceId","projectId","organizationId",environment,"bindingVersion","sourceUid",ticket)
        VALUES ('s','one','p','o','development',0,'uid',$1)`,
        [ticket],
      );
      expect((await b.query('SELECT id FROM "DatabaseSnapshot"')).rows).toEqual([{ id: 'legacy' }]);
      await a.query('COMMIT');
      await expect(b.query(intent)).rejects.toThrow('DAILY_ATTEMPT_HELD');
      await a.query(`UPDATE "DailyBackupAttempt" SET phase='REFUSED_BEFORE_INTENT' WHERE ticket=$1`, [ticket]);
      await a.query('BEGIN');
      expect((await a.query(claim, [next])).rowCount).toBe(1);

      const race = b.query(claim, [randomUUID()]);
      await a.query('COMMIT');
      expect((await race).rowCount).toBe(0);
      expect((await b.query('DELETE FROM "DatabaseSnapshot"')).rowCount).toBe(0);
      await a.query('BEGIN');
      await a.query("SELECT set_config('vibecore.daily_ticket',$1,true)", [next]);
      await a.query(intent);
      await a.query('COMMIT');
      await expect(b.query(intent)).rejects.toThrow('DAILY_ATTEMPT_HELD');
      expect((await b.query('SELECT phase FROM "DailyBackupAttempt"')).rows).toEqual([{ phase: 'INTENT' }]);
    } finally {
      await Promise.all(clients.map((client) => client.end()));
    }
  });

  it('admits a single recovered daily attempt across two PostgreSQL sessions', async () => {
    const { project, organization } = await seed();

    const instance = await prisma.databaseInstance.findUniqueOrThrow({
      where: { projectId_environment: { projectId: project.id, environment: 'development' } },
    });

    const snapshot = await store.createDatabaseSnapshot({ databaseInstanceId: instance.id, kind: 'auto' });
    const provider = resolveDefaultDatabaseProvisioner(store.backupProvenance);
    const source = resources.get(key('Cluster', clusterName(project.id)))!;

    const conditions = [
      { type: 'Ready', status: 'True' },
      { type: 'ContinuousArchiving', status: 'True' },
    ];
    source.status = { conditions };

    const uid = await provider.dailyBackupSourceUid!(project.id, organization.id, 'development');

    const input = {
      projectId: project.id,
      snapshotId: snapshot.id,
      environment: 'development' as const,
      expectedDailySourceUid: uid,
    };

    const schema = 'qa_daily_' + randomUUID().replaceAll('-', '');
    const clients = [new Client({ connectionString: url }), new Client({ connectionString: url })];
    const dir = new URL('../../../../scripts/qa/cnpg-daily-admission/', import.meta.url);
    const scope = [snapshot.id, instance.id, project.id, organization.id, 'development', instance.bindingVersion, uid];
    const transition = await readFile(new URL('transition.sql', dir), 'utf8');
    const originalCreates = createAttempts;

    try {
      await admin.query(`CREATE SCHEMA "${schema}"`);
      schemas.push(schema);

      for (const client of clients) {
        await client.connect();
        await client.query(`SET search_path TO "${schema}", public`);
      }
      await clients[0].query(await readFile(new URL('proposed.sql', dir), 'utf8'));
      await clients[0].query(
        `INSERT INTO "DailyBackupAttempt"
        ("snapshotId","instanceId","projectId","organizationId",environment,"bindingVersion","sourceUid")
        VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        scope,
      );
      conditions[1].status = 'False';
      await expect(provider.takeSnapshot(input)).rejects.toMatchObject({
        name: 'DailyBackupHealthRefusedBeforeIntent',
      });
      expect(createAttempts).toBe(originalCreates);
      expect((await clients[0].query(transition, [...scope, 'refuse', 1])).rowCount).toBe(1);
      conditions[1].status = 'True';

      const claims = await Promise.all(clients.map((client) => client.query(transition, [...scope, 'claim', 1])));
      expect(claims.map((r) => r.rowCount).sort()).toEqual([0, 1]);
      await expect(provider.takeSnapshot(input)).resolves.toEqual({ applied: true });
      expect(createAttempts).toBe(originalCreates + 1);
      expect((await clients[1].query(transition, [...scope, 'refuse', 2])).rowCount).toBe(0);
    } finally {
      await Promise.all(clients.map((client) => client.end()));
    }
  });

  it.each(['development', 'production'] as const)(
    'accepts actual CUID manual/automatic and checkpoint identities in %s without legacy overwrite',
    async (environment) => {
      const { project } = await seed();

      const instance = await prisma.databaseInstance.findUniqueOrThrow({
        where: { projectId_environment: { projectId: project.id, environment } },
      });

      const provider = resolveDefaultDatabaseProvisioner(store.backupProvenance);
      expect(project.id).toHaveLength(25);

      for (const kind of ['manual', 'auto'] as const) {
        const snapshot = await store.createDatabaseSnapshot({ databaseInstanceId: instance.id, kind });
        expect(snapshot.id).toHaveLength(25);

        const legacyName = onDemandBackupName(project.id, snapshot.id, environment);
        expect(`${clusterName(project.id, environment)}-${snapshot.id}`.length).toBeGreaterThan(53);

        const legacy: K8sObject = {
          apiVersion: 'postgresql.cnpg.io/v1',
          kind: 'Backup',
          metadata: { name: legacyName, namespace: 'project-databases', uid: randomUUID() },
          status: { phase: 'completed' },
        };
        resources.set(key('Backup', legacyName), legacy);
        expect(await provider.takeSnapshot({ projectId: project.id, snapshotId: snapshot.id, environment })).toEqual({
          applied: true,
        });
        expect(
          await provider.backupStatus({ projectId: project.id, snapshotId: snapshot.id, environment }),
        ).toMatchObject({ found: true, completed: true });

        const record = await store.backupProvenance.get(project.id, environment, snapshot.id);
        expect(record?.backupName).toMatch(/^bkp-v2-[a-f0-9]{40}$/);
        expect(record?.backupUid).toBe(resources.get(key('Backup', record!.backupName))?.metadata.uid);
        expect(resources.get(key('Backup', legacyName))).toEqual(legacy);

        const fresh = createDatabaseClient({ poolMax: 1 });

        try {
          expect(
            await resolveDefaultDatabaseProvisioner(new PrismaDatabaseBackupProvenanceRepository(fresh)).backupStatus({
              projectId: project.id,
              snapshotId: snapshot.id,
              environment,
            }),
          ).toMatchObject({ completed: true });
        } finally {
          await fresh.$disconnect();
        }
      }

      const checkpoint = `ckdb_${randomUUID().slice(0, 12)}`;
      expect(onDemandBackupName(project.id, checkpoint, environment)).toContain('_');
      expect(await provider.takeSnapshot({ projectId: project.id, snapshotId: checkpoint, environment })).toEqual({
        applied: true,
      });
      expect(provenBackupName(project.id, checkpoint, environment)).not.toContain('_');
    },
  );
  it('passes the production migration guard with its production backup and performs real local transactional DDL', async () => {
    const { project, organization } = await seed();
    const schema = `backup_migration_${randomUUID().replaceAll('-', '')}`;
    schemas.push(schema);
    await admin.query(`CREATE SCHEMA "${schema}"`);

    const connection = new URL(url!);
    connection.searchParams.set('options', `-c search_path=${schema}`);

    const provider = resolveDefaultDatabaseProvisioner(store.backupProvenance);

    const request = {
      store,
      provisioner: provider,
      projectId: project.id,
      organizationId: organization.id,
      environment: 'production',
      idempotencyKey: randomUUID(),
      migrations: [{ name: '001_current.sql', sql: 'CREATE TABLE migration_probe (value text)' }],
      connectionString: connection.toString(),
      applySql: createPostgresMigrationApplier({ sha256: (text) => createHash('sha256').update(text).digest('hex') }),
      sleep: async () => {},
      backupTimeoutMs: 1000,
    };

    const result = await runPublishMigration(request);
    expect(result).toMatchObject({ ok: true, state: 'COMMITTED' });

    const intents = await prisma.databaseBackupProvenance.findMany({ where: { projectId: project.id } });
    expect(intents).toHaveLength(1);
    expect(intents[0].environment).toBe('production');
    expect(intents[0].snapshotId).toMatch(/^mig_c/);
    expect(intents[0].sourceName).toBe(clusterName(project.id, 'production'));
    expect((await admin.query('SELECT to_regclass($1) AS name', [`${schema}.migration_probe`])).rows[0].name).toBe(
      `${schema}.migration_probe`,
    );

    const before = created;
    expect(await runPublishMigration(request)).toMatchObject({ ok: true, replayed: true });
    expect(created).toBe(before);
  });
  it.each(['open', 'closed', 'sql-error'] as const)(
    'durably admits production migration before backup/DDL and preserves debt: %s',
    async (mode) => {
      const { project, organization } = await seed();
      const schema = `admitted_migration_${randomUUID().replaceAll('-', '')}`;
      schemas.push(schema);
      await admin.query(`CREATE SCHEMA "${schema}"`);
      const uri = new URL(url!);
      uri.searchParams.set('options', `-c search_path=${schema}`);
      const connection = { key: 'PROD_DATABASE_URL', source: 'secret', kind: 'postgres', value: uri.toString() };
      await store.upsertProjectSecret({
        projectId: project.id,
        key: connection.key,
        valueEncrypted: encryptJson({ value: connection.value }),
      });
      const instance = await store.getDatabaseInstanceByProject(project.id, 'production');
      expect(instance).toBeDefined();
      if (mode === 'closed') {
        await new PrismaDatabaseRestoreRepository(prisma).admit({
          instance: instance!,
          expectedOrganizationId: organization.id,
          targetTimestamp: new Date(Date.now() - 60000).toISOString(),
        });
      }
      const backupCount = created;
      const admission = new PrismaRestoreWorkAdmission(prisma);
      const request = {
        store,
        provisioner: resolveDefaultDatabaseProvisioner(store.backupProvenance),
        projectId: project.id,
        organizationId: organization.id,
        environment: 'production',
        idempotencyKey: randomUUID(),
        connectionString: connection.value,
        migrations: [
          {
            name: '001.sql',
            sql: mode === 'sql-error' ? 'SELECT nonexistent_admission_column' : 'CREATE TABLE admitted_probe(id int)',
          },
        ],
        beforeEffects: async ({ executionId }: { executionId: string }) => admitDatabaseWrite(admission, store, project, connection, publishMigrationOwner(executionId)),
        applySql: createPostgresMigrationApplier({ sha256: (text) => createHash('sha256').update(text).digest('hex') }),
        sleep: async () => {},
        backupTimeoutMs: 1000,
      };
      if (mode === 'closed') {
        await expect(runPublishMigration(request)).rejects.toMatchObject({ code: 'RESTORE_WORK_ADMISSION_CLOSED' });
        expect(created).toBe(backupCount);
        expect(await prisma.dBMigrationExecution.count({ where: { projectId: project.id } })).toBe(0);
      } else {
        expect(await runPublishMigration(request)).toMatchObject({ ok: mode === 'open' });
        expect(created).toBe(backupCount + 1);
        const ticket = await prisma.databaseRestoreAdmittedWork.findFirstOrThrow({ where: { instanceId: instance!.id } });
        expect(await inspectPublishMigrationWork(prisma, {
          ticketId: ticket.id, instanceId: instance!.id, projectId: project.id,
          organizationId: organization.id, environment: 'production',
          bindingVersion: ticket.bindingVersion, targetRef: ticket.targetRef,
        })).toMatchObject({ kind: 'JOURNAL_OBSERVED', snapshotIntentObserved: true, canSettle: false, canResume: false });
        expect(ticket.settledAt).toBeNull();

      }
      expect(
        await prisma.databaseRestoreAdmittedWork.count({ where: { instanceId: instance!.id, settledAt: null } }),
      ).toBe(mode === 'closed' ? 0 : 1);
      expect((await admin.query('SELECT to_regclass($1) AS name', [`${schema}.admitted_probe`])).rows[0].name).toBe(
        mode === 'open' ? `${schema}.admitted_probe` : null,
      );
    },
  );

  it('reads a durable orphan after admission acknowledgement is lost without creating journal or snapshot', async () => {
    const { project, organization } = await seed();
    const instance = (await store.getDatabaseInstanceByProject(project.id, 'production'))!;
    const backupCount = created;
    const admission = new PrismaRestoreWorkAdmission(prisma);
    const request = {
      store, provisioner: resolveDefaultDatabaseProvisioner(store.backupProvenance),
      projectId: project.id, organizationId: organization.id, environment: 'production',
      idempotencyKey: randomUUID(), connectionString: 'never-used', migrations: [],
      applySql: async () => { throw new Error('must not run'); },
      beforeEffects: async ({ executionId }: { executionId: string }) => {
        await admission.admit({ instanceId: instance.id, projectId: project.id,
          organizationId: organization.id, environment: 'production',
          bindingVersion: instance.bindingVersion ?? 0, targetRef: instance.activeTargetRef ?? null,
          ownerIncarnation: publishMigrationOwner(executionId) });
        throw new Error('simulated lost admission acknowledgement');
      },
    };
    await expect(runPublishMigration(request)).rejects.toThrow('simulated lost admission acknowledgement');
    const ticket = await prisma.databaseRestoreAdmittedWork.findFirstOrThrow({ where: { instanceId: instance.id } });
    expect(await inspectPublishMigrationWork(prisma, { ticketId: ticket.id, instanceId: instance.id,
      projectId: project.id, organizationId: organization.id, environment: 'production',
      bindingVersion: ticket.bindingVersion, targetRef: ticket.targetRef,
    })).toMatchObject({ kind: 'JOURNAL_NOT_OBSERVED', snapshotIntentObserved: false, canSettle: false, canResume: false });
    expect(ticket.settledAt).toBeNull();
    expect(created).toBe(backupCount);
    expect(await prisma.dBMigrationExecution.count({ where: { projectId: project.id } })).toBe(0);
  });

  it('reconciles lost acknowledgement and concurrent creation, then rejects UID replacement and legacy adoption', async () => {
    const { project } = await seed();

    const request = {
      projectId: project.id,
      snapshotId: `ckdb_${randomUUID().slice(0, 12)}`,
      environment: 'development' as DatabaseEnvironment,
    };

    const before = created;
    loseNextAcknowledgement = true;

    const [a, b] = await Promise.all([
      resolveDefaultDatabaseProvisioner(store.backupProvenance).takeSnapshot(request),
      resolveDefaultDatabaseProvisioner(store.backupProvenance).takeSnapshot(request),
    ]);
    expect(a).toEqual({ applied: true });
    expect(b).toEqual({ applied: true });
    expect(created - before).toBe(1);

    const record = await store.backupProvenance.get(request.projectId, request.environment, request.snapshotId);
    const resource = resources.get(key('Backup', record!.backupName))!;
    resources.set(key('Backup', record!.backupName), {
      ...resource,
      metadata: { ...resource.metadata, uid: randomUUID() },
    });
    expect(await resolveDefaultDatabaseProvisioner(store.backupProvenance).backupStatus(request)).toMatchObject({
      completed: false,
    });
    resources.delete(key('Backup', record!.backupName));

    const attempts = createAttempts;
    await expect(resolveDefaultDatabaseProvisioner(store.backupProvenance).takeSnapshot(request)).rejects.toThrow();
    expect(createAttempts).toBe(attempts);
    expect(
      await resolveDefaultDatabaseProvisioner(store.backupProvenance).backupStatus({
        ...request,
        snapshotId: 'unlinked-legacy',
      }),
    ).toMatchObject({ found: false, completed: false });
  });
});
