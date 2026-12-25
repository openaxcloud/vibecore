import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { verifyImportRestart } from './verify-import-restart.mjs';

const databaseRequire = createRequire(new URL('../../packages/database/package.json', import.meta.url));
const driverRequire = createRequire(databaseRequire.resolve('@prisma/adapter-pg'));
const { Client } = driverRequire('pg');
test('API process stops after the real manifest commit; independent restart reads exactly one private project', async () => {
  // Require an installed native engine and make a new database with no TCP listener.
  for (const tool of ['initdb', 'pg_ctl']) {
    execFileSync(tool, ['--version'], { stdio: 'ignore' });
  }

  const dir = await mkdtemp(join(tmpdir(), 'api-private-crash-'));
  const data = join(dir, 'database');
  const connectionString = 'postgresql://postgres@localhost/postgres?host=' + encodeURIComponent(dir);
  const client = new Client({ connectionString });
  const db = { exec: (sql) => client.query(sql), query: (sql, params) => client.query(sql, params) };

  let started = false;

  try {
    execFileSync('initdb', ['-D', data, '-U', 'postgres', '--auth-local=trust', '--auth-host=reject'], {
      stdio: 'ignore',
    });
    execFileSync(
      'pg_ctl',
      ['-D', data, '-l', join(dir, 'postgres.log'), '-o', "-c listen_addresses='' -k " + dir, '-w', 'start'],
      { stdio: 'ignore' },
    );
    started = true;
    await client.connect();

    await verifyImportRestart({ db, dir, connectionString });
  } finally {
    await client.end().catch(() => {});

    if (started) {
      execFileSync('pg_ctl', ['-D', data, '-m', 'fast', '-w', 'stop'], { stdio: 'ignore' });
    }

    await rm(dir, { recursive: true, force: true });
  }
});
