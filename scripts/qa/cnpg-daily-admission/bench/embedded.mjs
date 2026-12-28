import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { Duplex } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

// Synthetic in-process PostgreSQL wire transport. No database address or connection string is accepted.
const root = new URL('../../../../', import.meta.url);
const api = createRequire(new URL('services/api/package.json', root));
const database = createRequire(new URL('packages/database/package.json', root));

const pgLiteRoot = resolve(process.argv[2]);
const { PGlite } = await import(pathToFileURL(resolve(pgLiteRoot, 'index.js')));
const { vector } = await import(pathToFileURL(resolve(pgLiteRoot, 'vector/index.js')));
const db = new PGlite({ extensions: { vector } });

class EmbeddedWire extends Duplex {
  connect() {
    queueMicrotask(() => this.emit('connect'));
    return this;
  }
  ref() {
    return this;
  }
  unref() {
    return this;
  }
  setNoDelay() {
    return this;
  }
  setKeepAlive() {
    return this;
  }
  _read() {}
  _write(message, encoding, callback) {
    db.execProtocolRaw(message).then((reply) => {
      if (reply.length) {
        this.push(Buffer.from(reply));
      }

      callback();
    }, callback);
  }
}

const { PrismaClient } = database('./src/index.ts');
const { PrismaPg } = database('@prisma/adapter-pg');

const prisma = new PrismaClient({
  adapter: new PrismaPg({
    stream: () => new EmbeddedWire(),
    max: 1,
    user: 'postgres',
    database: 'postgres',
    password: 'fixture',
    ssl: false,
  }),
});

const read = (name) => readFile(new URL(name, import.meta.url), 'utf8');

let app;

try {
  const migrations = new URL('packages/database/prisma/migrations/', root);

  for (const name of (await readdir(migrations)).filter((name) => /^\d{4}_/.test(name)).sort()) {
    await db.exec(await readFile(new URL(name + '/migration.sql', migrations), 'utf8'));
  }
  await db.exec("SET vibecore.synthetic_daily_bench = 'on'");
  await db.exec(await read('up.sql'));
  Object.assign(process.env, {
    NODE_ENV: 'test',
    DB_ROLLBACK_ENABLED: 'true',
    DB_BACKUP_BUCKET: 'fixture',
    WORKSPACE_MANAGER_URL: 'https://manager.invalid',
    INTERNAL_API_SHARED_SECRET: 'fixture',
    WORKSPACE_MANAGER_SHARED_SECRET: 'fixture',
    REDIS_URL: '',
  });

  const { PrismaApiStore } = api('./src/prisma-store.ts');
  const { buildApiApp } = api('./src/app.ts');
  const { PrismaDailyAttemptJournal } = api('./src/daily-attempt-journal.ts');
  const { clusterName } = api('./src/database-provisioner.ts');

  const store = new PrismaApiStore(prisma);
  const org = await prisma.organization.create({ data: { name: 'Fixture', slug: 'fixture' } });
  const instances = [];

  for (const slug of ['first', 'second']) {
    const project = await prisma.project.create({ data: { name: slug, slug, organizationId: org.id } });
    instances.push(
      await prisma.databaseInstance.create({
        data: { projectId: project.id, organizationId: org.id, environment: 'development', status: 'ACTIVE' },
      }),
    );
  }

  const [first, second] = instances;

  let phase = 'late-refusal';
  let reads = 0;
  let complete = true;

  const created = [];
  const backups = new Map();

  let lostClaimFor;

  async function openApi() {
    const journal = new PrismaDailyAttemptJournal(prisma);
    const claim = journal.claim.bind(journal);

    journal.claim = async (...args) => {
      const result = await claim(...args);

      if (args[0].id === lostClaimFor) {
        throw new Error('injected loss after committed transaction');
      }

      return result;
    };
    app = await buildApiApp({
      store,
      dailyAttemptJournal: journal,
      loggerStream: {
        write() {
          return true;
        },
      },
    });

    return app.listen({ host: '127.0.0.1', port: 0 });
  }

  let origin = await openApi();

  globalThis.fetch = async (url, init = {}) => {
    const endpoint = new URL(url);
    assert.equal(endpoint.origin, 'https://manager.invalid');

    const name = endpoint.searchParams.get('name');

    if (endpoint.pathname === '/databases/backup-activity') {
      assert.equal(endpoint.searchParams.get('requireComplete'), 'true');

      const terminal =
        phase === 'advance'
          ? [...backups.values()]
              .filter((b) => b.metadata.labels['vibecore.ai/project-id'] === second.projectId)
              .map((b) => ({
                name: b.metadata.name,
                cluster: b.spec.cluster.name,
                phase: 'completed',
                createdAt: new Date().toISOString(),
              }))
          : [];

      return Response.json(complete ? { complete: true, backups: terminal } : { backups: [] });
    }

    if (endpoint.pathname === '/databases/resource') {
      if (endpoint.searchParams.get('kind') === 'Backup') {
        const b = backups.get(name);
        return phase === 'advance' && b?.metadata.labels['vibecore.ai/project-id'] === second.projectId
          ? Response.json({ ...b, status: { phase: 'completed' } })
          : new Response(null, { status: 404 });
      }

      const instance = instances.find((i) => clusterName(i.projectId) === name);
      assert.ok(instance);

      const isFirst = instance === first;
      const unhealthy = isFirst && ++reads === 2 && phase === 'late-refusal';

      return Response.json({
        apiVersion: 'postgresql.cnpg.io/v1',
        kind: 'Cluster',
        metadata: {
          name,
          namespace: 'project-databases',
          uid: phase === 'replacement' && isFirst ? 'other-uid' : 'uid-' + instance.id,
          labels: { 'vibecore.ai/project-id': instance.projectId, 'vibecore.ai/org-id': org.id },
        },
        status: {
          conditions: [
            { type: 'Ready', status: 'True' },
            { type: 'ContinuousArchiving', status: unhealthy ? 'False' : 'True' },
          ],
        },
      });
    }

    assert.equal(endpoint.pathname, '/databases/backups');

    const { manifest } = JSON.parse(init.body);
    const project = manifest.metadata.labels['vibecore.ai/project-id'];
    created.push(project);
    assert.ok(!backups.has(manifest.metadata.name));

    const backup = { ...manifest, metadata: { ...manifest.metadata, uid: 'backup-' + created.length } };
    backups.set(manifest.metadata.name, backup);

    if (project === first.projectId) {
      throw new Error('lost acknowledgement');
    }

    return Response.json(backup);
  };

  async function run() {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [
        '--import',
        'tsx',
        '--input-type=module',
        '--eval',
        "import {triggerDatabaseMaintenance} from './src/index.ts'; console.log(JSON.stringify(await triggerDatabaseMaintenance()));",
      ],
      {
        cwd: new URL('services/worker/', root),
        env: { NODE_ENV: 'test', API_INTERNAL_URL: origin, INTERNAL_API_SHARED_SECRET: 'fixture' },
        timeout: 20000,
      },
    );
    return JSON.parse(stdout.trim());
  }

  const state = () =>
    prisma.$queryRaw`SELECT "instanceId",phase,attempt FROM "DailyBackupAttempt" ORDER BY "instanceId"`;

  const one = async () => (await state()).find((row) => row.instanceId === first.id);
  assert.equal((await run()).submitted, 1);
  assert.deepEqual(created, [second.projectId]);
  assert.equal((await one()).phase, 'REFUSED_BEFORE_INTENT');

  const originalSnapshot = await prisma.databaseSnapshot.findFirstOrThrow({ where: { databaseInstanceId: first.id } });
  await prisma.databaseSnapshot.update({ where: { id: originalSnapshot.id }, data: { expiresAt: new Date(0) } });
  complete = false;
  await run();
  complete = true;
  phase = 'replacement';
  await run();
  assert.equal((await one()).attempt, 1);
  phase = 'healthy';
  await app.close();
  origin = await openApi();
  await Promise.all([run(), run()]);
  await run();
  assert.deepEqual(created, [second.projectId, first.projectId]);
  assert.deepEqual(await one(), { instanceId: first.id, phase: 'INTENT', attempt: 2 });

  const renewed = await prisma.databaseSnapshot.findUniqueOrThrow({ where: { id: originalSnapshot.id } });
  assert.ok(renewed.expiresAt.getTime() > Date.now());
  assert.equal(await prisma.databaseSnapshot.count(), 2);
  assert.equal(await prisma.databaseBackupProvenance.count(), 2);
  assert.equal(await store.pruneExpiredDatabaseSnapshots(Date.now() + 365 * 86400000), 0);

  const project = await prisma.project.create({ data: { name: 'Third', slug: 'third', organizationId: org.id } });

  const third = await prisma.databaseInstance.create({
    data: { projectId: project.id, organizationId: org.id, environment: 'development', status: 'ACTIVE' },
  });
  instances.push(third);
  lostClaimFor = third.id;
  await run();
  lostClaimFor = undefined;
  await run();
  assert.equal((await state()).find((r) => r.instanceId === third.id).phase, 'CLAIMED');
  assert.equal(await prisma.databaseSnapshot.count({ where: { databaseInstanceId: third.id } }), 1);
  assert.ok(!created.includes(third.projectId));
  phase = 'advance';
  await prisma.databaseSnapshot.updateMany({
    where: { databaseInstanceId: second.id },
    data: { createdAt: new Date(Date.now() - 2 * 86400000) },
  });
  assert.equal((await run()).submitted, 0);
  await db.query(
    `UPDATE "DailyBackupAttempt" SET "claimedAt"=CURRENT_TIMESTAMP - interval '2 days' WHERE "instanceId"=$1`,
    [second.id],
  );
  assert.equal((await run()).submitted, 1);
  assert.equal(await store.pruneExpiredDatabaseSnapshots(Date.now() + 365 * 86400000), 1);
  assert.equal(await prisma.databaseSnapshot.count(), 3);
  console.log(
    'PASS three synthetic database instances: migrated embedded engine, Prisma, worker HTTP, concurrent recovery once, lost create/claim acknowledgements, restart, retention and terminal rollover',
  );
} finally {
  await app?.close();
  await prisma.$disconnect();
  await db.close();
}
