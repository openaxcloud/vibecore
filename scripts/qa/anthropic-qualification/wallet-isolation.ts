// Qualification gate only. No transport, external payment, sweep or shared-fixture cleanup.
import assert from 'node:assert/strict';
import { Client } from 'pg';
import { openWalletRole, walletGrants } from './ci-wallet-roles.js';
import { randomUUID } from 'node:crypto';
import { createDatabaseClient } from '@vibecore/database';
import { PrismaApiStore } from '../../../services/api/src/prisma-store.js';
import { debitCredits } from '../../../services/api/src/credits-service.js';
import type { ApiStore } from '../../../services/api/src/store.js';
import { TestApiStore } from '../../../services/api/src/tests/test-api-store.js';
import { validateCiDatabaseTarget } from '../database-restore-ci.js';

async function verify(owner: ApiStore, other: ApiStore, organizationId: string) {
  await owner.recordCreditEntry({
    organizationId,
    deltaCents: 100,
    kind: 'GRANT',
    reason: 'local qualification fixture',
  });
  const reserve = () => owner.reserveCredits({ organizationId, amountCents: 100, expiresAtMs: Date.now() + 60_000 });
  const hold = await reserve();
  assert.ok(hold);
  assert.equal(await reserve(), undefined);
  const second = await debitCredits(other, {
    organizationId,
    amountCents: 100,
    reason: 'local competing checkpoint',
    nowMs: Date.now(),
  });
  assert.equal(second.fromBalance, 0, 'QUALIFICATION_HELD_CREDIT_SPENDABLE_BY_ANOTHER_CHECKPOINT');
  assert.equal(await owner.getSpendableCreditBalance(organizationId), 0);
  await assert.rejects(
    other.recordCreditEntry({
      organizationId,
      deltaCents: -1,
      kind: 'ADJUSTMENT',
      reason: 'synthetic protected debit',
    }),
  );
  assert.equal((await owner.getCreditWallet(organizationId))?.balanceCents, 100);
  assert.equal(await owner.releaseCreditReservation({ id: hold.id }), true);
  const draws = await Promise.all(
    [owner, other].map((store) =>
      debitCredits(store, {
        organizationId,
        amountCents: 70,
        reason: 'synthetic concurrent checkpoint',
        nowMs: Date.now(),
      }),
    ),
  );
  assert.deepEqual(
    draws.map((draw) => draw.fromBalance).sort((a, b) => a - b),
    [30, 70],
  );
  assert.equal((await owner.getCreditWallet(organizationId))?.balanceCents, 0);
}

async function main() {
  const mode = process.argv[2];
  if (mode === '--memory') {
    const store = new TestApiStore();
    await verify(store, store, randomUUID());
    return;
  }
  assert.equal(mode, '--ci-pg16');
  const url = validateCiDatabaseTarget(process.env);
  const fixture = createDatabaseClient({ poolMax: 1 });
  const admin = new Client({ connectionString: url.href });
  await admin.connect();
  const openStore = async () => {
    const login = await openWalletRole(admin, 'public', walletGrants);
    await login.client.end();
    const previous = process.env.DATABASE_URL!;
    try {
      process.env.DATABASE_URL = login.url;
      return { db: createDatabaseClient({ poolMax: 1 }), role: login.role };
    } finally {
      process.env.DATABASE_URL = previous;
    }
  };
  const left = await openStore();
  const right = await openStore();
  const a = left.db,
    b = right.db;
  try {
    const identity = (db: typeof a) =>
      db.$queryRaw<
        Array<{ pid: number; major: number; login: string }>
      >`SELECT session_user AS login, pg_backend_pid() AS pid, current_setting('server_version_num')::int / 10000 AS major`;
    const [[first], [second]] = await Promise.all([identity(a), identity(b)]);
    assert.notEqual(first.login, second.login);
    assert.equal(first.login, left.role);
    assert.equal(second.login, right.role);
    assert.equal(first.major, 16);
    assert.equal(second.major, 16);
    assert.notEqual(first.pid, second.pid);
    // Unique data in the existing disposable CI service. Never adopt another org.
    const org = await fixture.organization.create({
      data: { slug: 'qualification-' + randomUUID(), name: 'Qualification fixture' },
    });
    await verify(new PrismaApiStore(a), new PrismaApiStore(b), org.id);
  } finally {
    await Promise.all([a.$disconnect(), b.$disconnect(), fixture.$disconnect(), admin.end()]);
  }
}
main()
  .then(() => {
    if (process.argv[2] === '--ci-pg16') console.log('QUALIFICATION_ISOLATION_VERIFIED');
  })
  .catch((error) => {
    console.error(error instanceof assert.AssertionError ? error.message : 'QUALIFICATION_WALLET_GATE_FAILED');
    process.exitCode = 1;
  });
