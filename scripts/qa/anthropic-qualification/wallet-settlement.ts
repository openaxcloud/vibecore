import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import {
  reconcileQualificationWallet,
  reconcileUnsentWallet,
  armQualificationWallet,
  expireUnarmedWallet,
  reserveQualificationWallet,
  settleQualificationWallet,
  type WalletDatabase,
  type WalletScope,
} from '../../../services/api/src/qualification-wallet.js';
import { openQualificationCiPostgres } from './ci-pg16.js';

import { openWalletRole, walletGrants } from './ci-wallet-roles.js';

async function main() {
  const native = process.argv[2] === '--ci-pg16';
  assert.ok(native || process.argv[2] === '--pglite');
  const req = createRequire(import.meta.url);
  const load = createRequire(createRequire(req.resolve('prisma/package.json')).resolve('@prisma/dev'));
  const local = native ? undefined : new (load('@electric-sql/pglite').PGlite)();
  const service = native ? await openQualificationCiPostgres() : undefined;
  const first = service?.db ?? local;
  const second = service?.gatewayDb ?? local;
  function adapter(client: typeof first): WalletDatabase {
    if (local)
      return (work) =>
        local.transaction((tx: typeof local) => work({ query: async (sql, args) => (await tx.query(sql, args)).rows }));
    return async (work) => {
      await client.query('BEGIN');
      try {
        const value = await work({ query: async (sql, args) => (await client.query(sql, args)).rows });
        await client.query('COMMIT');
        return value;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    };
  }
  const roles: Awaited<ReturnType<typeof openWalletRole>>[] = [];
  try {
    // Fresh private schema (or database for PGlite); prerequisites for the real wallet migrations.
    await first.exec('CREATE TABLE "Plan"(id text PRIMARY KEY); CREATE TABLE "Organization"(id text PRIMARY KEY)');
    for (const name of [
      '0036_credits_wallet_and_model_registry',
      '0037_credit_packs_and_power_tiers',
      '0086_credit_reservations',
    ]) {
      await first.exec(await readFile('packages/database/prisma/migrations/' + name + '/migration.sql', 'utf8'));
    }
    await first.exec(
      `INSERT INTO "Organization" VALUES ('o'); INSERT INTO "CreditWallet"(id,"organizationId","balanceCents","updatedAt") VALUES ('w','o',100,now())`,
    );
    if (service) {
      for (let i = 0; i < 2; i++) roles.push(await openWalletRole(service.fixture, service.schema, walletGrants));
      assert.notEqual(roles[0].pid, roles[1].pid);
      assert.notEqual(roles[0].role, roles[1].role);
    }
    const a = adapter(roles[0]?.client ?? first),
      b = adapter(roles[1]?.client ?? second);
    const scope: WalletScope = {
      actor: 'a',
      organization: 'o',
      project: 'p',
      run: 'r',
      route: '/internal/qualification/chat',
      sessionHash: '1'.repeat(64),
      permitHash: '2'.repeat(64),
    };
    const expires = new Date(Date.now() + 60000);
    const balance = async () => (await first.query('SELECT "balanceCents","heldCents" FROM "CreditWallet"')).rows[0];
    await Promise.all([
      reserveQualificationWallet(a, scope, 100, expires),
      reserveQualificationWallet(b, scope, 100, expires),
    ]);
    assert.deepEqual(await balance(), { balanceCents: 100, heldCents: 100 });
    await assert.rejects(reserveQualificationWallet(a, { ...scope, permitHash: '3'.repeat(64) }, 1, expires));
    assert.deepEqual((await Promise.all([armQualificationWallet(a, scope), armQualificationWallet(b, scope)])).sort(), [
      false,
      true,
    ]);
    await first.exec(`UPDATE "CreditReservation" SET "expiresAt"=now()-interval '1 second'`);
    assert.equal(await expireUnarmedWallet(b, scope), false);
    assert.equal(await armQualificationWallet(b, scope), false);
    const receipt = '4'.repeat(64);
    await assert.rejects(
      settleQualificationWallet(b, { ...scope, actor: 'other' }, receipt, 60, { input: 100, output: 10, rawCents: 1 }),
    );
    await assert.rejects(settleQualificationWallet(b, scope, receipt, 101, { input: 100, output: 10, rawCents: 1 }));
    assert.deepEqual(await balance(), { balanceCents: 100, heldCents: 100 });
    await Promise.all([
      settleQualificationWallet(a, scope, receipt, 60, { input: 100, output: 10, rawCents: 1 }),
      settleQualificationWallet(b, scope, receipt, 60, { input: 100, output: 10, rawCents: 1 }),
    ]);
    assert.deepEqual(await balance(), { balanceCents: 40, heldCents: 0 });
    await assert.rejects(
      settleQualificationWallet(a, scope, '5'.repeat(64), 60, { input: 100, output: 10, rawCents: 1 }),
    );
    await assert.rejects(settleQualificationWallet(a, scope, receipt, 59, { input: 100, output: 10, rawCents: 1 }));
    const next = { ...scope, permitHash: '6'.repeat(64) };
    await reserveQualificationWallet(a, next, 40, expires);
    await first.exec(
      `UPDATE "CreditReservation" SET "expiresAt"=now()-interval '1 second' WHERE status='QUALIFICATION_READY'`,
    );
    assert.equal(await expireUnarmedWallet(a, next), true);
    assert.equal(await expireUnarmedWallet(b, next), false);
    assert.deepEqual(await balance(), { balanceCents: 40, heldCents: 0 });
    const last = { ...scope, permitHash: '7'.repeat(64) };
    await reserveQualificationWallet(b, last, 40, expires);
    assert.equal(await armQualificationWallet(a, last), true);
    await assert.rejects(settleQualificationWallet(a, last, receipt, 40, { input: 100, output: 10, rawCents: 1 }));
    assert.deepEqual(await balance(), { balanceCents: 40, heldCents: 40 });
    await settleQualificationWallet(a, last, '8'.repeat(64), 40, { input: 100, output: 10, rawCents: 1 });
    assert.deepEqual(await balance(), { balanceCents: 0, heldCents: 0 });
    assert.deepEqual((await first.query('SELECT "deltaCents" FROM "CreditLedger" ORDER BY "deltaCents"')).rows, [
      { deltaCents: -60 },
      { deltaCents: -40 },
    ]);
    for (const migration of ['001-enrollment', '002-bound-send', '003-bound-usage', '004-gateway-receipt']) {
      await first.exec(await readFile('scripts/qa/anthropic-qualification/' + migration + '.sql', 'utf8'));
    }
    const observed = { ...scope, permitHash: 'a'.repeat(64) };
    await first.exec(`UPDATE "CreditWallet" SET "balanceCents"=10;
      INSERT INTO qualification_member VALUES ('a','o','p');`);
    await first.query(
      `INSERT INTO qualification_envelope(account,organization,project,run,cap,expires,tariff,permit_hash,permit_expires)
      VALUES ('a','o','p','r',240960,now()+interval '1 hour','haiku45-standard-usd-v1',$1,now()+interval '1 minute')`,
      [observed.permitHash],
    );
    await reserveQualificationWallet(a, observed, 10, expires);
    assert.equal(await armQualificationWallet(a, observed), true);
    if (service) {
      roles.push(await openWalletRole(service.fixture, service.schema, ['SELECT ON qualification_envelope']));
      roles.push(
        await openWalletRole(service.fixture, service.schema, [
          'SELECT ON qualification_envelope',
          'UPDATE(canceled_unsent,permit_expires) ON qualification_envelope',
        ]),
      );
    }
    const reader = roles[2]?.client ?? second;
    const registry = {
      query: async <T>(sql: string, args: unknown[]): Promise<T[]> => (await reader.query(sql, args)).rows,
    };
    await assert.rejects(reconcileQualificationWallet(a, registry, observed, 0.3));
    // Materialize the same terminal row that the captive handler's integration suite verifies.
    await first.exec(`UPDATE qualification_envelope SET ticket_until=permit_expires,ticket_digest=repeat('d',64),consumed_digest=repeat('d',64), calls=ARRAY['turn:0'], committed=240960,
      body_digest=repeat('a',64),usage_input=50000,usage_output=1,measured_microusd=50005`);
    await assert.rejects(reconcileQualificationWallet(a, registry, { ...observed, sessionHash: 'b'.repeat(64) }, 0.3));
    await first.exec(`INSERT INTO "CreditPack"(id,"organizationId","purchasedCents","remainingCents","expiresAt")
      VALUES ('old','o',2,2,now()+interval '1 day'),('new','o',3,3,now()+interval '2 days'),('expired','o',99,99,now()-interval '1 day')`);
    const checkpointId = 'qualification:' + observed.permitHash;
    await first.query(`INSERT INTO "AgentCheckpoint"(id,"organizationId") VALUES ($1,'o')`, [checkpointId]);
    await assert.rejects(reconcileQualificationWallet(a, registry, observed, 0.3));
    assert.deepEqual(await balance(), { balanceCents: 10, heldCents: 10 });
    assert.equal((await first.query(`SELECT "remainingCents" AS n FROM "CreditPack" WHERE id='old'`)).rows[0].n, 2);
    // Remove only the deliberately seeded partial checkpoint from this disposable fixture.
    await first.query(`DELETE FROM "AgentCheckpoint" WHERE id=$1 AND status='PENDING'`, [checkpointId]);
    const loseCommittedReply: WalletDatabase = async (work) => {
      await a(work);
      throw new Error('synthetic lost commit response');
    };
    await assert.rejects(
      reconcileQualificationWallet(loseCommittedReply, registry, observed, 0.3),
      /lost commit response/,
    );
    await reconcileQualificationWallet(a, registry, observed, 0.3);
    assert.deepEqual(await balance(), { balanceCents: 7, heldCents: 0 });
    assert.deepEqual((await first.query('SELECT "remainingCents" AS n FROM "CreditPack" ORDER BY id')).rows, [
      { n: 99 },
      { n: 0 },
      { n: 0 },
    ]);
    assert.deepEqual(
      (
        await first.query(
          'SELECT "inputTokens","outputTokens","creditCents","rawProviderCents","buildTier",status FROM "AgentCheckpoint" WHERE "inputTokens"=50000',
        )
      ).rows,
      [
        {
          inputTokens: 50000,
          outputTokens: 1,
          creditCents: 8,
          rawProviderCents: 6,
          buildTier: 'lite',
          status: 'COMPLETED',
        },
      ],
    );
    const receiptRow = (
      await first.query(`SELECT metadata,"deltaCents" AS delta FROM "CreditLedger" WHERE "checkpointId"=$1`, [
        checkpointId,
      ])
    ).rows[0];
    assert.equal(receiptRow.delta, -3);
    assert.deepEqual(receiptRow.metadata.packs, [
      { packId: 'old', cents: 2 },
      { packId: 'new', cents: 3 },
    ]);
    const canceled = { ...scope, actor: 'b', organization: 'o2', project: 'p2', run: 'r2', permitHash: 'b'.repeat(64) };
    await first.exec(`INSERT INTO "Organization" VALUES ('o2'); INSERT INTO "CreditWallet"(id,"organizationId","balanceCents","updatedAt") VALUES ('w2','o2',100,now());
      INSERT INTO qualification_member VALUES ('b','o2','p2');`);
    await first.query(
      `INSERT INTO qualification_envelope(account,organization,project,run,cap,expires,tariff,permit_hash,permit_expires)
      VALUES ('b','o2','p2','r2',240960,now()+interval '1 hour','haiku45-standard-usd-v1',$1,now()+interval '1 minute')`,
      [canceled.permitHash],
    );
    await reserveQualificationWallet(a, canceled, 100, expires);
    assert.equal(await armQualificationWallet(a, canceled), true);
    await assert.rejects(reconcileUnsentWallet(a, registry, canceled));
    const { fenceUnsentQualification } = await import('../../../services/api/src/qualification-unsent.js');
    assert.equal(
      await fenceUnsentQualification(roles[3]?.client ?? second, {
        account: canceled.actor,
        organization: canceled.organization,
        project: canceled.project,
        run: canceled.run,
        hash: canceled.permitHash,
      }),
      true,
    );
    await reconcileUnsentWallet(a, registry, canceled);
    await reconcileUnsentWallet(b, registry, canceled);
    assert.deepEqual((await first.query(`SELECT "balanceCents","heldCents" FROM "CreditWallet" WHERE id='w2'`)).rows, [
      { balanceCents: 100, heldCents: 0 },
    ]);
  } finally {
    await Promise.all(roles.map((login) => login.client.end()));
    await first.close();
  }
}
main()
  .then(() => {
    if (process.argv[2] === '--ci-pg16') console.log('QUALIFICATION_SETTLEMENT_VERIFIED');
  })
  .catch((error) => {
    console.error('QUALIFICATION_WALLET_SETTLEMENT_FAILED');
    process.exitCode = 1;
  });
