/*
 * Standalone qualification, only ever starts its own port-0 Redis on a
 * private Unix socket. No URL, existing connection or service is accepted.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const requireWorker = createRequire(new URL('../../../services/worker/package.json', import.meta.url));
const Redis = requireWorker('ioredis');
const { Queue } = requireWorker('bullmq');

async function qualify() {
  const dir = await mkdtemp(join(tmpdir(), 'native-redis-fence-'));
  const socket = join(dir, 'redis.sock');
  const acl = join(dir, 'local.acl');

  const adminKey = randomBytes(24).toString('hex'),
    writerKey = randomBytes(24).toString('hex');

  let child, exited;

  const clients = [],
    queues = [];

  function boot() {
    child = spawn(
      'redis-server',
      [
        '--port',
        '0',
        '--dir',
        dir,
        '--unixsocket',
        socket,
        '--unixsocketperm',
        '700',
        '--aclfile',
        acl,
        '--appendonly',
        'no',
        '--save',
        '',
      ],
      { stdio: ['ignore', 'pipe', 'ignore'] },
    );
    exited = once(child, 'exit');
    exited.catch(() => {});

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('PRIVATE_REDIS_START_TIMEOUT')), 10000);

      const finish = (fn) => {
        clearTimeout(timer);
        fn();
      };

      let tail = '';
      child.stdout.on('data', (data) => {
        tail = (tail + data.toString()).slice(-8192);

        if (/ready to accept connections/i.test(tail)) {
          finish(resolve);
        }
      });
      child.once('error', (err) =>
        finish(() => reject(Error(err.code === 'ENOENT' ? 'REDIS_SERVER_MISSING' : 'PRIVATE_REDIS_START_FAILED'))),
      );
      child.once('exit', () => finish(() => reject(Error('PRIVATE_REDIS_EXITED'))));
    });
  }

  function connect(username, password) {
    const c = new Redis({
      path: socket,
      username,
      password,
      lazyConnect: true,
      retryStrategy: () => null,
      maxRetriesPerRequest: 0,
      enableReadyCheck: false,
      connectTimeout: 3000,
    });
    c.on('error', () => {});
    clients.push(c);

    return c;
  }

  function queue(c) {
    const q = new Queue('deploy-jobs', { connection: c, skipVersionCheck: true });
    queues.push(q);

    return q;
  }

  async function stop() {
    for (const q of queues.splice(0)) {
      await q.close();
    }

    for (const c of clients.splice(0)) {
      c.disconnect();
    }

    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
      await exited;
    }
  }

  try {
    // The startup ACL is always fenced. Enrollment is in-memory only.
    await writeFile(
      acl,
      `user default off\nuser controller on >${adminKey} ~* +@all\nuser producer off >${writerKey} ~* -@all\n`,
      { mode: 0o600 },
    );
    await boot();

    const control = connect('controller', adminKey);
    await control.connect();
    await control.acl('SETUSER', 'producer', 'on', '+@all', '-@admin', '-@dangerous');

    const old = connect('producer', writerKey);
    await old.connect();

    const producer = queue(old),
      inspector = queue(control);

    const first = await producer.add('fixture', {}, { jobId: 'fixture-first' });
    assert.equal(await first.getState(), 'waiting');
    await first.remove();

    /*
     * Atomic Redis authorization change applies to already connected clients;
     * no job is active and no worker is killed on this disposable instance.
     */
    await control.acl('SETUSER', 'producer', 'off', '-@all');

    const before = await inspector.getJobCounts(
      'waiting',
      'active',
      'delayed',
      'paused',
      'prioritized',
      'waiting-children',
    );
    assert.ok(Object.values(before).every((n) => n === 0));
    assert.equal(await inspector.getJobSchedulersCount(), 0);
    await assert.rejects(producer.add('fixture', {}, { jobId: 'late' }), /NOPERM|WRONGPASS/);

    const fresh = connect('producer', writerKey);
    await assert.rejects(fresh.ping(), /WRONGPASS|NOAUTH|closed/i);
    assert.deepEqual(
      await inspector.getJobCounts('waiting', 'active', 'delayed', 'paused', 'prioritized', 'waiting-children'),
      before,
    );
    await stop();
    await boot();

    const restartedAdmin = connect('controller', adminKey);
    await restartedAdmin.connect();
    assert.equal(await restartedAdmin.ping(), 'PONG');
    await assert.rejects(connect('producer', writerKey).ping(), /WRONGPASS|NOAUTH|closed/i);
    console.log('PASS isolated Redis/BullMQ: old connection denied after snapshot, new and restarted producer denied');
  } finally {
    await stop();
    await rm(dir, { recursive: true, force: true });
  }
}
await qualify();
