/*
 * Run only in the existing job's disposable pgvector service. The service teardown
 * owns the database lifetime, including after a killed runner. Never drop an existing DB.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { verifyImportRestart } from './verify-import-restart.mjs';

test('PG16 private Git reservation, SIGKILL, concurrent restart and independent clone', async () => {
  const service = 'postgresql://vibecore:vibecore@127.0.0.1:55432/vibecore';
  assert.ok(
    process.env.GITHUB_ACTIONS === 'true' && process.env.CI === 'true' && process.env.DATABASE_URL === service,
    'requires the dedicated Production CI PostgreSQL service',
  );

  const databaseRequire = createRequire(new URL('../../packages/database/package.json', import.meta.url));
  const { Client } = createRequire(databaseRequire.resolve('@prisma/adapter-pg'))('pg');
  const admin = new Client({ connectionString: service });
  const name = 'private_git_ci_' + randomUUID().replaceAll('-', '');
  const database = new URL(service);
  database.pathname = '/' + name;

  const client = new Client({ connectionString: database.href });
  const dir = await mkdtemp(join(tmpdir(), 'ci-private-git-'));

  try {
    await admin.connect();

    const {
      rows: [info],
    } = await admin.query(
      "SELECT current_setting('server_version_num')::int AS version, EXISTS (SELECT FROM pg_available_extensions WHERE name='vector') AS vector",
    );
    assert.equal(Math.floor(info.version / 10000), 16);
    assert.equal(info.vector, true);
    await admin.query('CREATE DATABASE ' + name + ' TEMPLATE template0');
    await client.connect();
    assert.equal((await client.query('SELECT current_database() AS name')).rows[0].name, name);
    await verifyImportRestart({
      dir,
      connectionString: database.href,
      db: { exec: (sql) => client.query(sql), query: (sql, params) => client.query(sql, params) },
    });
  } finally {
    try {
      await Promise.all([client.end(), admin.end()]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
});
