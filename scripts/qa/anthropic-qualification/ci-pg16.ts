// The existing CI service owns this small unique schema until job teardown.
// Never adopt, truncate or drop a pre-existing schema.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Client } from 'pg';
import { validateCiDatabaseTarget } from '../database-restore-ci.js';

export async function openQualificationCiPostgres() {
  const url = validateCiDatabaseTarget(process.env);
  const schema = 'qualification_' + randomBytes(16).toString('hex');
  const clients = [0, 1].map(
    () =>
      new Client({
        connectionString: url.href,
        connectionTimeoutMillis: 3000,
        statement_timeout: 5000,
        lock_timeout: 3000,
      }),
  );
  const close = () => Promise.all(clients.map((client) => client.end()));
  try {
    const pids = new Set();
    for (const client of clients) {
      await client.connect();
      const {
        rows: [row],
      } = await client.query(
        "SELECT pg_backend_pid() AS pid, current_setting('server_version_num')::int / 10000 AS major, current_database() AS db",
      );
      assert.equal(row.major, 16);
      assert.equal(row.db, 'vibecore');
      pids.add(row.pid);
    }
    assert.equal(pids.size, 2);
    await clients[0].query('CREATE SCHEMA ' + schema);
    for (const client of clients) {
      await client.query('SET search_path TO ' + schema);
      assert.equal((await client.query('SELECT current_schema() AS name')).rows[0].name, schema);
    }
    return {
      db: { exec: (sql: string) => clients[0].query(sql), query: clients[0].query.bind(clients[0]), close },
      gatewayDb: clients[1],
      fixture: clients[0],
      schema,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
