// Test harness. Owns its data directory, socket and both backend connections.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';

export async function openLocalQualificationPostgres() {
  const bin = '/usr/lib/postgresql/16/bin';
  for (const name of ['postgres', 'initdb', 'pg_ctl']) await access(join(bin, name), constants.X_OK);
  assert.match(execFileSync(join(bin, 'postgres'), ['--version'], { encoding: 'utf8' }), /PostgreSQL\) 16\./);
  assert.notEqual(process.getuid(), 0);
  const root = await mkdtemp('/tmp/vibecore-qualification-pg16-');
  const data = join(root, 'data');
  const socket = join(root, 'socket');
  const run = (name, args) =>
    execFileSync(join(bin, name), args, {
      env: { PATH: bin + ':/usr/bin:/bin', HOME: root, LC_ALL: 'C' },
      stdio: 'pipe',
    });
  const clients = [];
  async function close() {
    await Promise.allSettled(clients.map((client) => client.end()));
    // If pg_ctl start partially succeeded, stop that exact instance before removing its files.
    if (
      await readFile(join(data, 'postmaster.pid')).then(
        () => true,
        (error) => {
          if (error.code === 'ENOENT') return false;
          throw error;
        },
      )
    ) {
      run('pg_ctl', ['-D', data, '-m', 'fast', '-w', 'stop']);
    }
    await rm(root, { recursive: true, force: true });
  }
  try {
    await mkdir(socket, { mode: 0o700 });
    run('initdb', ['-D', data, '-U', 'qualification', '--auth-local=trust', '--auth-host=reject', '--no-instructions']);
    run('pg_ctl', [
      '-D',
      data,
      '-l',
      join(root, 'postgres.log'),
      '-o',
      `-c listen_addresses='' -k ${socket} -p 55446`,
      '-w',
      'start',
    ]);
    const pids = new Set();
    for (let i = 0; i < 2; i++) {
      const client = new pg.Client({
        host: socket,
        port: 55446,
        user: 'qualification',
        database: 'postgres',
        ssl: false,
      });
      clients.push(client);
      await client.connect();
      const {
        rows: [identity],
      } = await client.query(
        "SELECT pg_backend_pid() AS pid, current_setting('data_directory') AS dir, current_setting('listen_addresses') AS listen",
      );
      assert.equal(identity.dir, data);
      assert.equal(identity.listen, '');
      pids.add(identity.pid);
    }
    assert.equal(pids.size, 2);
    return {
      db: { exec: (sql) => clients[0].query(sql), query: (sql, values) => clients[0].query(sql, values), close },
      gatewayDb: clients[1],
    };
  } catch (error) {
    await close();
    throw error;
  }
}
