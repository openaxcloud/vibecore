import { createRequire } from 'node:module';
// A successful gateway call through the web LOGIN is a failure, even when the
// competing sessions, commercial checkpoint and all earlier CI gates pass.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { consumeQualificationTicket } from '../../../services/ai-gateway/src/qualification-messages.js';
import { openQualificationCiPostgres } from './ci-pg16.js';
import { openWalletRole } from './ci-wallet-roles.js';

async function verify() {
  const service = await openQualificationCiPostgres();
  const roles: Awaited<ReturnType<typeof openWalletRole>>[] = [];
  const enroll = async (grants: string[]) => {
    const login = await openWalletRole(service.fixture, service.schema, grants);
    roles.push(login);
    return login.client;
  };
  try {
    await matrix(service.db.exec, enroll);
    assert.equal(new Set(roles.map((r) => r.role)).size, 5);
    assert.equal(new Set(roles.map((r) => r.pid)).size, 5);
  } finally {
    await Promise.all(roles.map((r) => r.client.end()));
    await service.db.close();
  }
}
type Connection = {
  query(sql: string, args?: unknown[]): Promise<{ rows: Record<string, unknown>[]; rowCount: number | null }>;
};
async function matrix(exec: (sql: string) => Promise<unknown>, enroll: (grants: string[]) => Promise<Connection>) {
  for (const file of ['001-enrollment', '002-bound-send', '003-bound-usage', '004-gateway-receipt']) {
    await exec(await readFile('scripts/qa/anthropic-qualification/' + file + '.sql', 'utf8'));
  }
  const read = 'SELECT ON qualification_envelope,qualification_member';
  const issuer = await enroll([read, 'UPDATE(permit_hash,permit_expires,canceled_unsent) ON qualification_envelope']);
  const gateway = await enroll([read, 'UPDATE(consumed_digest) ON qualification_envelope']);
  const confirmer = await enroll([
    read,
    'UPDATE(pending,usage_input,usage_output,measured_microusd) ON qualification_envelope',
  ]);
  const web = await enroll([
    read,
    'UPDATE(pending,ticket_digest,body_digest,ticket_until,committed,calls,turns) ON qualification_envelope',
  ]);
  const settlement = await enroll(['SELECT ON qualification_envelope']);
  await exec(`INSERT INTO qualification_member VALUES ('a','o','p');
      INSERT INTO qualification_envelope(account,organization,project,run,expires,tariff,cap)
      VALUES ('a','o','p','r',now()+interval '1 hour','haiku45-standard-usd-v1',240960)`);
  const proof = {
    account: 'a',
    organization: 'o',
    project: 'p',
    run: 'r',
    slot: 's',
    ticket: 'fixture-ticket',
    permitHash: 'a'.repeat(64),
    wire: 'fixture-body',
  };
  const digest = (value: string) => createHash('sha256').update(value).digest('hex');
  assert.equal(
    (await issuer.query("UPDATE qualification_envelope SET permit_hash=repeat('a',64),permit_expires=expires"))
      .rowCount,
    1,
  );
  const mint = () =>
    web.query(
      "UPDATE qualification_envelope SET committed=240960,calls=ARRAY['s'],pending='s',ticket_digest=$1,body_digest=$2,ticket_until=expires",
      [digest(proof.ticket), digest(proof.wire)],
    );
  assert.equal((await mint()).rowCount, 1);
  for (const client of [web, issuer, confirmer, settlement]) {
    await assert.rejects(
      consumeQualificationTicket(client, proof),
      { code: '42501' },
      'QUALIFICATION_NON_GATEWAY_CAN_CONSUME',
    );
  }
  await assert.rejects(
    web.query('UPDATE qualification_envelope SET ticket_digest=NULL'),
    /QUALIFICATION_IMMUTABLE_TICKET/,
  );
  await assert.rejects(gateway.query('UPDATE qualification_envelope SET ticket_digest=NULL'), { code: '42501' });
  for (const patch of [{ project: 'foreign' }, { permitHash: 'b'.repeat(64) }, { wire: 'other' }]) {
    assert.equal(await consumeQualificationTicket(gateway, { ...proof, ...patch }), false);
  }
  assert.equal(await consumeQualificationTicket(gateway, proof), true);
  assert.equal(await consumeQualificationTicket(gateway, proof), false);
  const confirm =
    'UPDATE qualification_envelope SET pending=NULL,usage_input=1,usage_output=1,measured_microusd=6 WHERE consumed_digest=ticket_digest AND measured_microusd IS NULL';
  for (const client of [web, issuer, gateway, settlement])
    await assert.rejects(client.query(confirm), { code: '42501' });
  assert.equal((await confirmer.query(confirm)).rowCount, 1);
  assert.equal((await confirmer.query(confirm)).rowCount, 0);
  assert.equal(
    (await settlement.query('SELECT measured_microusd FROM qualification_envelope')).rows[0].measured_microusd,
    6,
  );
}

// Single backend only: exercise real grants and triggers, without claiming native
// concurrency or authentication. CI never uses this branch or its receipt.
async function verifyLocalGrants() {
  const req = createRequire(import.meta.url);
  const load = createRequire(createRequire(req.resolve('prisma/package.json')).resolve('@prisma/dev'));
  const db = new (load('@electric-sql/pglite').PGlite)();
  let n = 0;
  try {
    await matrix(
      (sql) => db.exec(sql),
      async (grants) => {
        const role = 'fixture_role_' + ++n;
        await db.exec('CREATE ROLE ' + role);
        for (const grant of grants) await db.exec('GRANT ' + grant + ' TO ' + role);
        return {
          query: async (sql, args) => {
            await db.exec('SET ROLE ' + role);
            try {
              const r = await db.query(sql, args);
              return { rows: r.rows, rowCount: r.affectedRows };
            } finally {
              await db.exec('RESET ROLE');
            }
          },
        };
      },
    );
  } finally {
    await db.close();
  }
}
const local = process.argv[2] === '--pglite';
(local ? verifyLocalGrants() : verify())
  .then(() => console.log(local ? 'QUALIFICATION_LOCAL_GRANTS_VERIFIED' : 'QUALIFICATION_ROLE_MATRIX_VERIFIED'))
  .catch((error) => {
    console.error(
      error instanceof assert.AssertionError && error.message.includes('QUALIFICATION_NON_GATEWAY_CAN_CONSUME')
        ? 'QUALIFICATION_NON_GATEWAY_CAN_CONSUME'
        : 'QUALIFICATION_ROLE_GATE_FAILED',
    );
    process.exitCode = 1;
  });
