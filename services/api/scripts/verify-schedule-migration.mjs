import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, mkdtempSync, rmSync, symlinkSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Client } from 'pg';

// Local only. Creates temporary databases on a disposable PG16 cluster, never touches the source database.
const url = new URL(process.env.DATABASE_URL);
assert.equal(url.hostname, '127.0.0.1');
assert.equal(url.port, '25491');
assert.equal(process.env.SCHEDULE_MIGRATION_PROOF, 'local-disposable');
url.search = '';

const db = resolve('packages/database');
const temp = mkdtempSync(join(tmpdir(), 'schedule-'));
const migration = '0097_schedule_workflow_safe_integer';
const name = 'schedule_' + randomUUID().replaceAll('-', '');

function address(database) {
  const u = new URL(url);
  u.pathname = '/' + database;
  u.searchParams.set('options', '-c lock_timeout=60000');

  return u.href;
}

async function connect(database) {
  const c = new Client({ connectionString: address(database) });
  await c.connect();

  return c;
}

function deploy(database, expected = '') {
  const result = spawnSync(process.execPath, [join(db, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy'], {
    cwd: temp,
    env: { ...process.env, DATABASE_URL: address(database) },
    encoding: 'utf8',
    timeout: 60000,
  });

  const out = result.stdout + result.stderr;
  console.log(database.slice(name.length), result.status, out.match(/P\d{4}|55P03|57014|54000|No pending migrations/g));
  assert.equal(result.status, expected ? 1 : 0);

  for (const code of expected.split(' ')) {
    assert.ok(out.includes(code), code);
  }
}

const admin = await connect('postgres');
const created = [];
const insert = `INSERT INTO "ScheduledTask" ("id","organizationId","projectId","name","workflowId","cron","updatedAt") SELECT i::text,'org','project','task',i,'0 * * * *',now() FROM generate_series(1,$1::integer) i`;
const size = `SELECT pg_total_relation_size('"ScheduledTask"')::int AS bytes`;
const raw = readFileSync(join(db, 'prisma/migrations', migration, 'migration.sql'), 'utf8');

try {
  const version = (await admin.query('show server_version')).rows[0].server_version;
  console.log(version);
  assert.match(version, /^16\./);
  symlinkSync(join(db, 'node_modules'), join(temp, 'node_modules'));
  cpSync(join(db, 'prisma.config.ts'), join(temp, 'prisma.config.ts'));
  cpSync(join(db, 'prisma'), join(temp, 'prisma'), { recursive: true, filter: (path) => !path.endsWith(migration) });
  await admin.query('CREATE DATABASE ' + name);
  created.push(name);
  deploy(name);

  const base = await connect(name);

  try {
    assert.equal((await base.query('SELECT * FROM "_prisma_migrations" WHERE finished_at IS NOT NULL')).rowCount, 107);

    for (const n of [5000, 10000, 20000, 40000]) {
      await base.query('BEGIN');
      await base.query('TRUNCATE "ScheduledTaskRun", "ScheduledTask"');
      await base.query(insert, [n]);

      const bytes = (await base.query(size)).rows[0].bytes;
      const start = performance.now();
      assert.ok(raw.includes('ALTER TABLE "ScheduledTask"'));
      await base.query(raw.slice(raw.indexOf('ALTER TABLE "ScheduledTask"')).split(';')[0]);
      console.log(n, bytes, Math.round(performance.now() - start));
      await base.query('ROLLBACK');
    }
  } finally {
    await base.end();
  }

  // CASES
  cpSync(join(db, 'prisma/migrations', migration), join(temp, 'prisma/migrations', migration), { recursive: true });

  for (const [scenario, n, error] of [
    ['large', 20000, '54000'],
    ['locked', 3, '55P03'],
    ['slow', 3, '57014'],
    ['normal', 5000, ''],
  ]) {
    const database = name + scenario;
    await admin.query('CREATE DATABASE ' + database + ' TEMPLATE ' + name);
    created.push(database);

    const c = await connect(database);

    try {
      await c.query(insert, [n]);

      if (scenario === 'slow') {
        // A synthetic index whose rebuild stalls after the heap rewrite.
        await c.query(`CREATE FUNCTION probe(text) RETURNS text LANGUAGE SQL IMMUTABLE AS 'SELECT $1';
 CREATE INDEX slow_fixture ON "ScheduledTask"(probe("name"));
 CREATE OR REPLACE FUNCTION probe(text) RETURNS text LANGUAGE plpgsql IMMUTABLE AS $$BEGIN PERFORM pg_sleep(4); RETURN $1; END$$;`);
      }

      const fingerprint = async () =>
        (
          await c.query(`SELECT md5(string_agg(t::text,',' ORDER BY id)) AS digest, pg_typeof(min("workflowId"))::text AS type,pg_relation_filenode('"ScheduledTask"') AS file,
 (SELECT json_agg(ARRAY[indexrelid,pg_relation_filenode(indexrelid)] ORDER BY indexrelid) FROM pg_index WHERE indrelid='"ScheduledTask"'::regclass) AS indexes,
 (SELECT count(*)::int FROM pg_constraint WHERE conname='ScheduledTask_workflowId_safe') AS guards FROM "ScheduledTask" t`)
        ).rows[0];

      const before = await fingerprint();
      assert.equal(before.type, 'integer');

      const bytes = (await c.query(size)).rows[0].bytes;
      console.log(scenario, bytes);
      assert.equal(bytes > 2097152, scenario === 'large');

      if (scenario === 'locked') {
        await c.query('BEGIN; LOCK TABLE "ScheduledTask" IN ACCESS SHARE MODE');
      }

      const start = performance.now();
      deploy(database, error ? 'P3018 ' + error : '');
      console.log('deploy ms', Math.round(performance.now() - start));

      if (scenario === 'locked') {
        await c.query('ROLLBACK');
      }

      const after = await fingerprint();

      const receipt = (
        await c.query('SELECT finished_at,rolled_back_at,logs FROM "_prisma_migrations" WHERE migration_name=$1', [
          migration,
        ])
      ).rows;
      assert.equal(receipt.length, 1);

      if (error) {
        assert.deepEqual(after, before);
        assert.ok(after.indexes.length >= 5);
        assert.equal(receipt[0].finished_at, null);
        assert.equal(receipt[0].rolled_back_at, null);
        assert.ok(receipt[0].logs.includes(error));
        deploy(database, 'P3009');
        assert.deepEqual(await fingerprint(), before);
      } else {
        assert.ok(receipt[0].finished_at);
        assert.equal(after.digest, before.digest);
        assert.equal(after.type, 'double precision');
        assert.equal(after.guards, 1);
        await c.query('UPDATE "ScheduledTask" SET "workflowId"=$1::integer WHERE id=\'1\'', [2147483647]);
        await c.query('UPDATE "ScheduledTask" SET "workflowId"=$1 WHERE id=\'2\'', [1750000000000001]);
        assert.deepEqual(
          (await c.query('SELECT "workflowId" FROM "ScheduledTask" WHERE id IN (\'1\',\'2\') ORDER BY id')).rows.map(
            (r) => r.workflowId,
          ),
          [2147483647, 1750000000000001],
        );
        await assert.rejects(c.query('UPDATE "ScheduledTask" SET "workflowId"=0.5 WHERE id=\'3\''), { code: '23514' });
        deploy(database);
        assert.equal((await c.query('SELECT * FROM "_prisma_migrations" WHERE finished_at IS NOT NULL')).rowCount, 108);
      }
    } finally {
      await c.end();
    }
  }
} finally {
  for (const database of created.reverse()) {
    await admin.query('DROP DATABASE ' + database);
  }
  await admin.end();
  rmSync(temp, { recursive: true, force: true });
}
