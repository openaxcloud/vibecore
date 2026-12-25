import { fixtureAnchor, fixtureApproval } from './fixture-approval.mjs';
// Run on a local build. Only synthetic credentials, private temporary files and loopback HTTP.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPair, exportSPKI, SignJWT } from 'jose';
const dir = await mkdtemp(join(tmpdir(), 'vc-express-'));
const children = [];
const digest = 'sha256:' + 'a'.repeat(64);
const file = (name, value) => writeFile(join(dir, name), value, { mode: 0o600 });
async function start(role, old) {
  const child = spawn(
    process.execPath,
    ['--import', './scripts/qa/anthropic-qualification/express-captive.mjs', old || './server.mjs'],
    {
      env: {
        NODE_ENV: 'production',
        QUALIFICATION_ATTESTOR_PUBLIC_KEY: fixtureAnchor,
        PORT: '3188',
        QUALIFICATION_MOUNT: dir,
        QUALIFICATION_IMAGE_DIGEST: digest,
        QUALIFICATION_GATEWAY_HOST: 'fixture.svc.cluster.local',
        ...(role ? { VIBECORE_WEB_ROLE: role } : {}),
        ...(old ? { BUILD_PATH: process.env.QUALIFICATION_OLD_BUILD } : {}),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  children.push(child);
  const port = role ? 3187 : 3188;
  const listening = new Promise((resolve) =>
    child.stdout.on('data', (d) => {
      if (String(d).includes('localhost:' + port)) resolve();
    }),
  );
  child.stderr.resume();
  let timer;
  try {
    await Promise.race([
      listening,
      once(child, 'exit').then(() => {
        throw Error('Server startup failed');
      }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('Startup timeout')), 30000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
  return port;
}
async function stop() {
  while (children.length) {
    const child = children.pop();
    if (child.exitCode === null && child.signalCode === null) {
      const end = once(child, 'exit');
      child.kill('SIGTERM');
      await end;
    }
  }
}
try {
  const pair = await generateKeyPair('EdDSA');
  const token =
    'vcq1.' +
    (await new SignJWT({ organization: 'org', project: 'p', run: 'r' })
      .setProtectedHeader({ alg: 'EdDSA', typ: 'vc-qualification+jwt' })
      .setSubject('qa')
      .setIssuer('vibecore-qualification')
      .setAudience('vibecore-qualification-chat')
      .setIssuedAt()
      .setExpirationTime('120s')
      .sign(pair.privateKey));
  await file('session-public.pem', await exportSPKI(pair.publicKey));
  await file('gateway-url', 'https://fixture.svc.cluster.local/internal/qualification/messages');
  await file('gateway-token', 'vqgw1.' + 'c'.repeat(64));
  await file('registry-dsn', 'fixture');
  await file('sends', '');
  const gate = { digest, account: 'qa', organization: 'org', project: 'p', run: 'r', expires: Date.now() + 120000 };
  const approval = fixtureApproval('web', gate);
  await file('release.json', approval.snapshot);
  const post = (port, path, id) =>
    fetch('http://127.0.0.1:' + port + path, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      signal: AbortSignal.timeout(20000),
      body: JSON.stringify({
        projectId: 'p',
        clientMessageId: id,
        agentPower: { buildTier: 'lite' },
        chatMode: 'build',
        files: {},
        messages: [{ id, role: 'user', content: 'Create a tiny interactive counter' }],
      }),
    });
  const endpoint = '/internal/qualification/chat';
  const ordinary = await start();
  const dedicated = await start('signed-qualification');
  assert.equal((await post(ordinary, '/api/chat', 'ordinary')).status, 403);
  assert.equal((await post(dedicated, '/api/chat', 'wrong-path')).status, 403);
  await file('release.json', JSON.stringify({ ...gate, digest: 'sha256:' + 'b'.repeat(64) }));
  assert.equal((await post(dedicated, endpoint, 'wrong-release')).status, 503);
  await file('release.json', approval.snapshot);
  assert.equal((await post(dedicated, endpoint, 'missing-attestation')).status, 503);
  await file('approval.sig', approval.signature);
  assert.equal(await readFile(join(dir, 'sends'), 'utf8'), '');
  for (const id of ['first', 'again']) {
    const response = await post(dedicated, endpoint, id);
    assert.equal(response.status, 200);
    await response.text();
  }
  assert.equal(await readFile(join(dir, 'sends'), 'utf8'), '1\n');
  await rm(join(dir, 'release.json'));
  assert.equal((await post(dedicated, endpoint, 'closed')).status, 503);
  await stop();
  if (process.env.QUALIFICATION_OLD_SERVER && process.env.QUALIFICATION_OLD_BUILD) {
    await start(undefined, process.env.QUALIFICATION_OLD_SERVER);
    await assert.rejects(post(dedicated, endpoint, 'old'), (e) => e.cause?.code === 'ECONNREFUSED');
    console.log('Historical web running; dedicated port refused after rollback');
  }
  assert.equal(await readFile(join(dir, 'sends'), 'utf8'), '1\n');
  console.log('Ordinary 403, wrong release 503, one captured send after two turns, gate closed 503');
} finally {
  await stop();
  await rm(dir, { recursive: true, force: true });
}
