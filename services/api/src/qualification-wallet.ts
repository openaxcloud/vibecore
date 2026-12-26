// Internal wallet owner. No HTTP entry or runtime configuration installs this adapter.
// Callers must obtain the scope and receipt from the authenticated issuer / durable primary.
import { createHash } from 'node:crypto';
import { computeAiCostCents, computeCreditCostCents, planPackConsumption } from '@vibecore/billing';
import type { DatabaseClient } from '@vibecore/database';

export interface WalletScope {
  actor: string;
  organization: string;
  project: string;
  sessionHash: string;
  route: '/internal/qualification/chat';
  run: string;
  permitHash: string;
}

export interface WalletTransaction {
  query<T>(sql: string, args: unknown[]): Promise<T[]>;
}
export type WalletDatabase = <T>(work: (tx: WalletTransaction) => Promise<T>) => Promise<T>;

export function prismaWalletDatabase(client: DatabaseClient): WalletDatabase {
  return (work) =>
    client.$transaction((tx) =>
      work({
        // All statements below are static; values are PostgreSQL bind parameters.
        query: <T>(sql: string, args: unknown[]) => tx.$queryRawUnsafe<T[]>(sql, ...args),
      }),
    );
}

function requireState(value: unknown): asserts value {
  if (!value) throw Object.assign(new Error(), { code: 'QUALIFICATION_WALLET_REFUSED' });
}
function keys(scope: WalletScope) {
  requireState(
    scope.route === '/internal/qualification/chat' &&
      scope.actor &&
      scope.organization &&
      scope.project &&
      scope.run &&
      [scope.sessionHash, scope.permitHash].every((value) => /^[a-f0-9]{64}$/.test(value)),
  );
  const identity = JSON.stringify([
    scope.actor,
    scope.organization,
    scope.project,
    scope.sessionHash,
    scope.route,
    scope.run,
    scope.permitHash,
  ]);
  return [
    'qualification:' + scope.permitHash,
    scope.organization,
    scope.project,
    createHash('sha256').update(identity).digest('hex'),
  ];
}
const scoped = 'id=$1 AND "organizationId"=$2 AND "projectId"=$3 AND "conversationId"=$4';
const integer = (v: number) => Number.isSafeInteger(v) && v >= 0 && v <= 2147483647;

export function reserveQualificationWallet(db: WalletDatabase, scope: WalletScope, amount: number, expires: Date) {
  requireState(integer(amount) && amount > 0 && Number.isFinite(expires.getTime()));
  const args = [...keys(scope), amount, expires];
  return db(async (tx) => {
    const inserted = await tx.query(
      `INSERT INTO "CreditReservation"
      (id,"organizationId","projectId","conversationId","amountCents","expiresAt",status,"updatedAt")
      SELECT $1,$2,$3,$4,$5,$6,'QUALIFICATION_READY',now() WHERE $6::timestamp>clock_timestamp()
      ON CONFLICT (id) DO NOTHING RETURNING id`,
      args,
    );
    if (!inserted.length) {
      requireState(
        (
          await tx.query(
            `SELECT id FROM "CreditReservation" WHERE ${scoped}
        AND "amountCents"=$5 AND "expiresAt"=$6 AND "expiresAt">clock_timestamp() AND status='QUALIFICATION_READY' FOR UPDATE`,
            args,
          )
        ).length === 1,
      );
      return;
    }
    const held = await tx.query(
      `UPDATE "CreditWallet" SET "heldCents"="heldCents"+$2,"updatedAt"=now()
       WHERE "organizationId"=$1 AND "balanceCents"-"heldCents">=$2 RETURNING id`,
      [scope.organization, amount],
    );
    if (held.length !== 1) {
      requireState(
        (await tx.query('SELECT id FROM "CreditWallet" WHERE "organizationId"=$1', [scope.organization])).length === 1,
      );
      throw Object.assign(new Error(), { code: 'QUALIFICATION_CAPACITY_REFUSED' });
    }
  });
}

// Exclusive right to proceed. A lost response here is uncertain and cannot be replayed.
export function armQualificationWallet(db: WalletDatabase, scope: WalletScope) {
  return db(
    async (tx) =>
      (
        await tx.query(
          `UPDATE "CreditReservation" SET status='QUALIFICATION_IN_FLIGHT',"updatedAt"=now()
    WHERE ${scoped} AND status='QUALIFICATION_READY' AND "expiresAt">clock_timestamp() RETURNING id`,
          keys(scope),
        )
      ).length === 1,
  );
}

export function expireUnarmedWallet(db: WalletDatabase, scope: WalletScope) {
  return db(async (tx) => {
    const [hold] = await tx.query<{ amountCents: number }>(
      `UPDATE "CreditReservation" SET status='QUALIFICATION_EXPIRED',"updatedAt"=now()
      WHERE ${scoped} AND status='QUALIFICATION_READY' AND "expiresAt"<=clock_timestamp() RETURNING "amountCents"`,
      keys(scope),
    );
    if (!hold) return false;
    requireState(
      (
        await tx.query(
          `UPDATE "CreditWallet" SET "heldCents"="heldCents"-$2,"updatedAt"=now()
      WHERE "organizationId"=$1 AND "heldCents">=$2 RETURNING id`,
          [scope.organization, hold.amountCents],
        )
      ).length === 1,
    );
    return true;
  });
}

// amount is in commercial credit cents, computed by the billing owner; never provider micro-USD.
// A replay is successful only for the same immutable usage receipt AND charge.
export function settleQualificationWallet(
  db: WalletDatabase,
  scope: WalletScope,
  receiptHash: string,
  amount: number,
  usage: { input: number; output: number; rawCents: number },
) {
  requireState(
    /^[a-f0-9]{64}$/.test(receiptHash) &&
      integer(amount) &&
      integer(usage.input) &&
      integer(usage.output) &&
      integer(usage.rawCents),
  );
  const args = keys(scope);
  return db(async (tx) => {
    const [hold] = await tx.query<{ status: string; amountCents: number; settledCents: number | null }>(
      `SELECT status,"amountCents","settledCents"
      FROM "CreditReservation" WHERE ${scoped} FOR UPDATE`,
      args,
    );
    requireState(hold && amount <= hold.amountCents);
    if (hold.status === 'QUALIFICATION_SETTLED') {
      requireState(
        hold.settledCents === amount &&
          (
            await tx.query(
              `SELECT l.id FROM "CreditLedger" l JOIN "AgentCheckpoint" c ON c.id=l."checkpointId"
              WHERE l.id=$1 AND l."organizationId"=$2 AND c."organizationId"=$2 AND c.id=$3 AND c."creditCents"=$4
                AND c."inputTokens"=$5 AND c."outputTokens"=$6 AND c."rawProviderCents"=$7 AND c.status='COMPLETED'
                AND c."userId"=$8 AND c."projectId"=$9 AND c."runId"=$10 AND c."buildTier"='lite'
                AND (l.metadata->>'packCents')::int - l."deltaCents" = c."creditCents"`,
              [
                'qualification-receipt:' + receiptHash,
                scope.organization,
                args[0],
                amount,
                usage.input,
                usage.output,
                usage.rawCents,
                scope.actor,
                scope.project,
                scope.run,
              ],
            )
          ).length === 1,
      );
      return;
    }
    requireState(hold.status === 'QUALIFICATION_IN_FLIGHT');
    const packs = await tx.query<{ id: string; remainingCents: number; expiresAt: Date }>(
      `SELECT id,"remainingCents","expiresAt" FROM "CreditPack" WHERE "organizationId"=$1 AND "remainingCents">0
         AND "expiresAt">statement_timestamp() ORDER BY "expiresAt",id FOR UPDATE`,
      [scope.organization],
    );
    const [clock] = await tx.query<{ ms: string }>(
      `SELECT floor(extract(epoch FROM clock_timestamp())*1000)::text AS ms`,
      [],
    );
    const plan = planPackConsumption({ amountCents: amount, packs, nowMs: Number(clock.ms) });
    for (const debit of plan.packDebits) {
      requireState(
        (
          await tx.query(
            `UPDATE "CreditPack" SET "remainingCents"="remainingCents"-$2
        WHERE id=$1 AND "organizationId"=$3 AND "remainingCents">=$2 RETURNING id`,
            [debit.packId, debit.cents, scope.organization],
          )
        ).length === 1,
      );
    }
    // A pre-existing checkpoint without this terminal receipt is ambiguous: abort the transaction.
    await tx.query(
      `INSERT INTO "AgentCheckpoint" (id,"organizationId","projectId","userId","runId",status,"buildTier",
      "inputTokens","outputTokens","rawProviderCents","creditCents","completedAt")
      VALUES ($1,$2,$3,$4,$5,'COMPLETED','lite',$6,$7,$8,$9,now()) RETURNING id`,
      [
        args[0],
        scope.organization,
        scope.project,
        scope.actor,
        scope.run,
        usage.input,
        usage.output,
        usage.rawCents,
        amount,
      ],
    );
    const [wallet] = await tx.query<{ id: string }>(
      `UPDATE "CreditWallet" SET "heldCents"="heldCents"-$2,
      "balanceCents"="balanceCents"-$3,"updatedAt"=now() WHERE "organizationId"=$1
      AND "heldCents">=$2 AND "balanceCents">="heldCents" RETURNING id`,
      [scope.organization, hold.amountCents, plan.remainingFromBalance],
    );
    requireState(wallet);
    await tx.query(
      `INSERT INTO "CreditLedger" (id,"walletId","organizationId","deltaCents",kind,reason,"checkpointId",metadata)
      VALUES ($1,$2,$3,$4,'CONSUMPTION','agent checkpoint',$5,jsonb_build_object('packCents',$6::int,'packs',$7::jsonb)) RETURNING id`,
      [
        'qualification-receipt:' + receiptHash,
        wallet.id,
        scope.organization,
        -plan.remainingFromBalance,
        args[0],
        amount - plan.remainingFromBalance,
        JSON.stringify(plan.packDebits),
      ],
    );
    await tx.query(
      `UPDATE "CreditReservation" SET status='QUALIFICATION_SETTLED',"settledCents"=$5,"updatedAt"=now()
      WHERE ${scoped} RETURNING id`,
      [...args, amount],
    );
  });
}

// Reconciler reads the dedicated primary itself. Neither charge nor usage comes from an HTTP request.
export async function reconcileQualificationWallet(
  wallet: WalletDatabase,
  registry: WalletTransaction,
  scope: WalletScope,
  commercialMargin: number,
) {
  const binding = keys(scope);
  requireState(Number.isFinite(commercialMargin) && commercialMargin >= 0);
  const [usage] = await registry.query<{
    usage_input: number;
    usage_output: number;
    body_digest: string;
    slot: string;
  }>(
    `SELECT usage_input,usage_output,body_digest,calls[1] AS slot FROM qualification_envelope
       WHERE account=$1 AND organization=$2 AND project=$3 AND run=$4 AND permit_hash=$5
       AND tariff='haiku45-standard-usd-v1' AND max_calls=1 AND cardinality(calls)=1 AND pending IS NULL
       AND NOT canceled_unsent AND consumed_digest=ticket_digest AND measured_microusd=usage_input+5*usage_output`,
    [scope.actor, scope.organization, scope.project, scope.run, scope.permitHash],
  );
  requireState(
    usage &&
      integer(usage.usage_input) &&
      usage.usage_input <= 200000 &&
      integer(usage.usage_output) &&
      usage.usage_output <= 8192 &&
      /^[a-f0-9]{64}$/.test(usage.body_digest) &&
      usage.slot,
  );
  const price = computeAiCostCents({
    provider: 'anthropic',
    model: 'claude-haiku-4-5',
    inputTokens: usage.usage_input,
    outputTokens: usage.usage_output,
  });
  requireState(price.matched && price.model?.provider === 'anthropic');
  const amount = computeCreditCostCents({ rawProviderCents: price.costCents, margin: commercialMargin });
  const digest = createHash('sha256')
    .update(JSON.stringify([binding, usage.slot, usage.body_digest, usage.usage_input, usage.usage_output]))
    .digest('hex');
  await settleQualificationWallet(wallet, scope, digest, amount, {
    input: usage.usage_input,
    output: usage.usage_output,
    rawCents: price.costCents,
  });
}

// Only the registry owner's monotonic fence proves that dispatch can no longer occur.
export async function reconcileUnsentWallet(wallet: WalletDatabase, registry: WalletTransaction, scope: WalletScope) {
  const args = keys(scope);
  const proof = await registry.query(
    `SELECT 1 FROM qualification_envelope WHERE account=$1 AND organization=$2
    AND project=$3 AND run=$4 AND permit_hash=$5 AND max_calls=1 AND canceled_unsent
    AND cardinality(calls)=0 AND committed=0 AND pending IS NULL AND ticket_digest IS NULL AND measured_microusd IS NULL`,
    [scope.actor, scope.organization, scope.project, scope.run, scope.permitHash],
  );
  requireState(proof.length === 1);
  return wallet(async (tx) => {
    const [hold] = await tx.query<{ status: string; amountCents: number }>(
      `SELECT status,"amountCents" FROM "CreditReservation"
      WHERE ${scoped} FOR UPDATE`,
      args,
    );
    requireState(hold);
    if (hold.status === 'QUALIFICATION_UNSENT') return;
    requireState(['QUALIFICATION_READY', 'QUALIFICATION_IN_FLIGHT'].includes(hold.status));
    requireState(
      (
        await tx.query(
          `UPDATE "CreditWallet" SET "heldCents"="heldCents"-$2,"updatedAt"=now()
      WHERE "organizationId"=$1 AND "heldCents">=$2 RETURNING id`,
          [scope.organization, hold.amountCents],
        )
      ).length === 1,
    );
    await tx.query(
      `UPDATE "CreditReservation" SET status='QUALIFICATION_UNSENT',"updatedAt"=now() WHERE ${scoped} RETURNING id`,
      args,
    );
  });
}

// Intentionally no production bootstrap or credential lookup for this port.
export function captiveQualificationWallet(db: WalletDatabase, registry: WalletTransaction, margin: number) {
  requireState(process.env.NODE_ENV === 'test' && Number.isFinite(margin) && margin >= 0);
  const maximum = computeAiCostCents({
    provider: 'anthropic',
    model: 'claude-haiku-4-5',
    inputTokens: 200000,
    outputTokens: 8192,
  });
  requireState(maximum.matched && maximum.model?.provider === 'anthropic');
  const amount = computeCreditCostCents({ rawProviderCents: maximum.costCents, margin });
  return {
    reserve: (scope: WalletScope, expires: Date) => reserveQualificationWallet(db, scope, amount, expires),
    ready: (scope: WalletScope) =>
      db(
        async (tx) =>
          (
            await tx.query(
              `SELECT id FROM "CreditReservation" WHERE ${scoped} AND status='QUALIFICATION_READY' AND "expiresAt">clock_timestamp() AND "amountCents"=$5`,
              [...keys(scope), amount],
            )
          ).length === 1,
      ),
    arm: (scope: WalletScope) => armQualificationWallet(db, scope),
    settle: (scope: WalletScope) => reconcileQualificationWallet(db, registry, scope, margin),
    unsent: (scope: WalletScope) => reconcileUnsentWallet(db, registry, scope),
    margin,
  };
}
export type CaptiveQualificationWallet = ReturnType<typeof captiveQualificationWallet>;
