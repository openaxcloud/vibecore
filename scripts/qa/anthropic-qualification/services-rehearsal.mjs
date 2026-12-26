import { fixtureAnchor, fixtureApproval } from './fixture-approval.mjs';
// The only network targets are the three local, synthetic service entry points.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const dev = createRequire(createRequire(require.resolve('prisma/package.json')).resolve('@prisma/dev'));
const db = new (dev('@electric-sql/pglite').PGlite)();
const dir = await mkdtemp(join(tmpdir(), 'vc-services-'));
const children = [];
const digest = 'sha256:' + 'a'.repeat(64);
const peer = 'vqgw1.' + randomBytes(32).toString('hex');
const mount = (role) => join(dir, role);
const file = (role, name, v) => writeFile(join(mount(role), name), v, { mode: 0o600 });
const digests = { issuer: digest, web: 'sha256:' + 'b'.repeat(64), gateway: 'sha256:' + 'c'.repeat(64) };
let fixture;
function start(path, env) {
  const p = spawn(
    process.execPath,
    ['--import', 'tsx', '--import', './scripts/qa/anthropic-qualification/services-captive.mjs', path],
    {
      env: {
        NODE_ENV: 'test',
        QUALIFICATION_ATTESTOR_PUBLIC_KEY: fixtureAnchor,
        LOG_LEVEL: 'silent',
        QUALIFICATION_MOUNT: mount(env.VIBECORE_QUALIFICATION_ROLE || 'web'),
        QUALIFICATION_IMAGE_DIGEST: digests[env.VIBECORE_QUALIFICATION_ROLE || 'web'],
        ...env,
      },
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    },
  );
  children.push(p);
  p.on('message', async (m) => {
    if (m.fixture) {
      fixture = m.fixture;
      return;
    }
    if (!m.sql) return;
    try {
      const result = await db.query(m.sql, m.args);
      p.send({ seq: m.seq, rows: result.rows });
    } catch {
      p.send({ seq: m.seq, error: true });
    }
  });
  return p;
}
async function wait(test, p) {
  for (let i = 0; i < 300; i++) {
    if (p.exitCode !== null || p.signalCode !== null) throw Error('Fixture process stopped: ' + p.spawnargs.at(-1));
    if (await test()) return;
    await delay(100);
  }
  throw Error('Fixture process startup timeout: ' + p.spawnargs.at(-1));
}
const probe = (port) => async () => {
  try {
    await fetch('http://127.0.0.1:' + port + '/health', { signal: AbortSignal.timeout(500) });
    return true;
  } catch {
    return false;
  }
};
const post = (port, path, token, body) =>
  fetch('http://127.0.0.1:' + port + path, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + token, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20000),
  });
try {
  await db.exec(await readFile(new URL('./001-enrollment.sql', import.meta.url), 'utf8'));
  const pair = generateKeyPairSync('ed25519');
  for (const role of ['issuer', 'gateway', 'web']) {
    await mkdir(mount(role), { mode: 0o700 });
    await file(role, 'registry-dsn', 'postgresql://fixture@127.0.0.1:1/fixture');
  }
  await file('issuer', 'session-private.pem', pair.privateKey.export({ type: 'pkcs8', format: 'pem' }));
  await file('web', 'session-public.pem', pair.publicKey.export({ type: 'spki', format: 'pem' }));
  for (const role of ['gateway', 'web']) await file(role, 'gateway-token', peer);
  await file('gateway', 'provider-token', 'captive-fixture');
  await file('web', 'gateway-url', 'https://fixture.svc.cluster.local/internal/qualification/messages');
  await file('gateway', 'sends', '');
  const api = start('services/api/src/server.ts', {
    VIBECORE_QUALIFICATION_ROLE: 'issuer',
    DATABASE_URL: 'postgresql://fixture@localhost/fixture',
    API_HOST: '127.0.0.1',
  });
  await wait(() => !!fixture, api);
  const { token, account, organization, project } = fixture;
  for (const [role, image] of Object.entries(digests)) {
    const approval = fixtureApproval(role, {
      digest: image,
      account,
      organization,
      project,
      run: 'r',
      expires: Date.now() + 120000,
    });
    await file(role, 'release.json', approval.snapshot);
    await file(role, 'approval.sig', approval.signature);
  }
  await db.query('INSERT INTO qualification_member VALUES($1,$2,$3)', [account, organization, project]);
  await db.query(
    "INSERT INTO qualification_envelope(account,organization,project,run,expires,tariff,cap,max_calls) VALUES($1,$2,$3,'r',now()+interval '1 hour','haiku45-standard-usd-v1',240960,1)",
    [account, organization, project],
  );
  api.send({ ready: true });
  await wait(probe(3189), api);
  const path = '/projects/' + project + '/qualification-session';
  assert.equal((await post(3189, path, peer)).status, 401);
  const issued = await post(3189, path, token);
  assert.equal(issued.status, 200);
  const { session } = await issued.json();
  const gw = start('services/ai-gateway/src/server.ts', { VIBECORE_QUALIFICATION_ROLE: 'gateway' });
  await wait(probe(3190), gw);
  assert.equal((await post(3190, '/internal/qualification/messages', token, {})).status, 403);
  assert.equal((await post(3190, '/chat/completions', peer, {})).status, 403);
  const web = start('server.mjs', {
    VIBECORE_WEB_ROLE: 'signed-qualification',
    QUALIFICATION_GATEWAY_HOST: 'fixture.svc.cluster.local',
  });
  await wait(probe(3187), web);
  for (const id of ['first', 'second']) {
    const response = await post(3187, '/internal/qualification/chat', session, {
      projectId: project,
      clientMessageId: id,
      agentPower: { buildTier: 'lite' },
      chatMode: 'build',
      files: {},
      messages: [{ id, role: 'user', content: 'Create a tiny interactive counter' }],
    });
    assert.equal(response.status, 200);
    await response.text();
  }
  assert.equal(await readFile(join(mount('gateway'), 'sends'), 'utf8'), '1\n');
  assert.deepEqual(
    (
      await db.query(
        'SELECT committed::int AS cost,pending,ticket_digest IS NULL AS consumed FROM qualification_envelope',
      )
    ).rows,
    [{ cost: 240960, pending: 'first:0', consumed: true }],
  );
  await rm(join(mount('issuer'), 'release.json'));
  assert.equal((await post(3189, path, token)).status, 503);
  const end = once(gw, 'exit');
  gw.kill('SIGTERM');
  await end;
  const mixed = start('services/ai-gateway/src/server.ts', {
    VIBECORE_QUALIFICATION_ROLE: 'gateway',
    AI_GATEWAY_SHARED_SECRET: 'ordinary-fixture',
  });
  const [exit] = await once(mixed, 'exit');
  assert.notEqual(exit, 0);
  // Existing binary in ordinary mode stays available on its ordinary port.
  const old = start(process.env.QUALIFICATION_OLD_GATEWAY || 'services/ai-gateway/src/server.ts', {
    AI_GATEWAY_PORT: '3130',
  });
  await wait(probe(3130), old);
  assert.equal((await fetch('http://127.0.0.1:3130/health')).status, 200);
  // The new ordinary gateway explicitly rejects the dedicated peer. The legacy gateway has no route.
  assert.equal((await post(3130, '/internal/qualification/messages', peer, {})).status, process.env.QUALIFICATION_OLD_GATEWAY ? 404 : 403);
  await assert.rejects(
    post(3190, '/internal/qualification/messages', peer, {}),
    (e) => e.cause?.code === 'ECONNREFUSED',
  );
  fixture = undefined;
  const normal = start('services/api/src/server.ts', {
    API_PORT: '3131',
    API_HOST: '127.0.0.1',
    FIXTURE_STORE: '1',
    DATABASE_URL: 'postgresql://fixture@127.0.0.1:1/fixture',
  });
  await wait(() => !!fixture, normal);
  normal.send({ ready: true });
  await wait(probe(3131), normal);
  assert.equal(
    (await fetch('http://127.0.0.1:3131/auth/me', { headers: { authorization: 'Bearer ' + fixture.token } })).status,
    200,
  );
  assert.equal(
    (await post(3131, '/projects/' + fixture.project + '/qualification-session', fixture.token)).status,
    404,
  );
  console.log('API issuer → Express → gateway: one send, loss retained, second turn stopped; wrong roles refused.');
} finally {
  await Promise.all(
    children.map(async (p) => {
      if (p.exitCode === null && p.signalCode === null) {
        const end = once(p, 'exit');
        p.kill('SIGKILL');
        await end;
      }
    }),
  );
  await db.close();
  await rm(dir, { recursive: true, force: true });
}
