// Qualification gate only. No transport, external payment, sweep or shared-fixture cleanup.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createDatabaseClient } from '@vibecore/database';
import { PrismaApiStore } from '../../../services/api/src/prisma-store';
import { debitCredits } from '../../../services/api/src/credits-service';
import type { ApiStore } from '../../../services/api/src/store';
import { TestApiStore } from '../../../services/api/src/tests/test-api-store';
import { validateCiDatabaseTarget } from '../database-restore-ci';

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
  validateCiDatabaseTarget(process.env);
  const a = createDatabaseClient({ poolMax: 1 });
  const b = createDatabaseClient({ poolMax: 1 });
  try {
    const identity = (db: typeof a) =>
      db.$queryRaw<
        Array<{ pid: number; major: number }>
      >`SELECT pg_backend_pid() AS pid, current_setting('server_version_num')::int / 10000 AS major`;
    const [[first], [second]] = await Promise.all([identity(a), identity(b)]);
    assert.equal(first.major, 16);
    assert.equal(second.major, 16);
    assert.notEqual(first.pid, second.pid);
    // Unique data in the existing disposable CI service. Never adopt another org.
    const org = await a.organization.create({
      data: { slug: 'qualification-' + randomUUID(), name: 'Qualification fixture' },
    });
    await verify(new PrismaApiStore(a), new PrismaApiStore(b), org.id);
  } finally {
    await Promise.all([a.$disconnect(), b.$disconnect()]);
  }
}
main().catch((error) => {
  console.error(error instanceof assert.AssertionError ? error.message : 'QUALIFICATION_WALLET_GATE_FAILED');
  process.exitCode = 1;
});
