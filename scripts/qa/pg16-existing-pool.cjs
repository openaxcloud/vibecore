// Standalone CI fixture. Run in the existing disposable "ci" job after pnpm install.
'use strict';
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { createRequire } = require('node:module');
const { resolve } = require('node:path');

async function main() {
  assert.equal(process.env.GITHUB_ACTIONS, 'true');
  assert.equal(process.env.GITHUB_JOB, 'ci');
  assert.equal(process.env.FIXTURE_PG16_FENCE, 'only-disposable-ci-postgres');
  const { Pool, Client } = createRequire(resolve('package.json'))('pg');
  const cfg = { host: '127.0.0.1', port: 55432, database: 'vibecore', user: 'vibecore',
    password: 'vibecore', ssl: false, connectionTimeoutMillis: 3000, options: '-c statement_timeout=5000' };
  const schema = 'fence_' + randomBytes(8).toString('hex');
  const old = schema + '_worker1', next = schema + '_worker2';
  const table = schema + '.cursor';
  const password = randomBytes(20).toString('hex');
  const admin = new Client(cfg);
  await admin.connect();
  let pool, held, newPool, created = false;
  try {
    const version = (await admin.query('SHOW server_version_num')).rows[0].server_version_num;
    assert.equal(Math.floor(Number(version) / 10000), 16);
    await admin.query(`BEGIN;
      CREATE SCHEMA ${schema};
      CREATE ROLE ${old} LOGIN PASSWORD '${password}';
      CREATE ROLE ${next} NOLOGIN PASSWORD '${password}';
      CREATE TABLE ${table} (n integer NOT NULL); INSERT INTO ${table} VALUES (0);
      GRANT USAGE ON SCHEMA ${schema} TO ${old}, ${next};
      GRANT SELECT, UPDATE ON ${table} TO ${old}; COMMIT`);
    created = true;
    pool = new Pool({ ...cfg, user: old, password, max: 1 });
    held = await pool.connect();
    const pid = async c => (await c.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    const original = await pid(held);
    assert.notEqual(original, await pid(admin));
    const write = 'UPDATE ' + table + ' SET n=n+1';
    await admin.query('ALTER ROLE ' + old + ' NOLOGIN');
    const rejected = new Client({ ...cfg, user: old, password });
    try { await assert.rejects(rejected.connect(), { code: '28000' }); } finally { await rejected.end(); }
    // NOLOGIN alone leaves the open backend writable.
    await held.query('BEGIN');
    await held.query(write);
    await admin.query("BEGIN; SET LOCAL lock_timeout='250ms'");
    await assert.rejects(admin.query('LOCK TABLE ' + table + ' IN ACCESS EXCLUSIVE MODE'), { code: '55P03' });
    await admin.query('ROLLBACK');
    await held.query('COMMIT');
    await admin.query(`BEGIN; LOCK TABLE ${table} IN ACCESS EXCLUSIVE MODE;
      REVOKE UPDATE ON ${table} FROM ${old}; COMMIT`);
    assert.equal(await pid(held), original);
    await assert.rejects(held.query(write), { code: '42501' });
    // Return to pool and reborrow the same authenticated backend.
    held.release(); held = await pool.connect();
    assert.equal(await pid(held), original);
    await assert.rejects(held.query(write), { code: '42501' });
    await admin.query(`BEGIN; GRANT SELECT, UPDATE ON ${table} TO ${next}; ALTER ROLE ${next} LOGIN; COMMIT`);
    newPool = new Pool({ ...cfg, user: next, password, max: 1 });
    await newPool.query(write);
    await assert.rejects(held.query(write), { code: '42501' });
    assert.equal((await admin.query('SELECT n FROM ' + table)).rows[0].n, 2);
    console.log('PG16 fence: old pool retained; in-flight lock refused; same backend denied; new epoch wrote; count=2');
  } finally {
    if (held) held.release(true);
    try {
      if (newPool) await newPool.end();
      if (pool) await pool.end();
      await admin.query('ROLLBACK');
      if (created) await admin.query(`BEGIN; DROP TABLE ${table}; DROP SCHEMA ${schema}; DROP ROLE ${old}, ${next}; COMMIT`);
    } finally { await admin.end(); }
  }
}
main().catch(e => { console.error('PG16 fixture failed', e.code || e.name); process.exitCode = 1; });
