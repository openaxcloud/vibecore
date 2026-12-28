import type { DatabaseClient } from '@vibecore/database';
import { expect, it, vi } from 'vitest';
import { PrismaApiStore } from './prisma-store.js';

const input = { id: 'message', conversationId: 'thread', role: 'assistant' as const, content: 'Reply' };
const row = { ...input, createdAt: new Date(), terminalReceipt: null };
const aborted = Object.assign(new Error('TransactionWriteConflict'), {
  name: 'DriverAdapterError',
  cause: { kind: 'TransactionWriteConflict', originalCode: '40001' },
});

function harness(rows: (typeof row | null)[], failures: number, error = aborted) {
  const aiMessage = {
    findUnique: vi.fn(async () => rows.shift() ?? null),
    create: vi.fn(async () => row),
    update: vi.fn(async () => row),
  };
  const transaction = vi.fn(async (callback) => {
    const result = await callback({ aiMessage });
    if (failures-- > 0) throw error;
    return result;
  });
  const store = new PrismaApiStore({ $transaction: transaction } as unknown as DatabaseClient);
  return { transaction, aiMessage, run: () => store.syncAiTranscriptMessage(input) };
}

it('retries a rolled back insert when the target remains absent', async () => {
  const test = harness([null, null], 1);
  await expect(test.run()).resolves.toMatchObject({ message: input });
  expect(test.transaction).toHaveBeenCalledTimes(2);
});

it.each([null, row])('preserves a concurrent winner after serialization failure (%j)', async (before) => {
  const test = harness([before, { ...row, content: 'Winner' }], 1);
  await expect(test.run()).rejects.toMatchObject({ statusCode: 409, code: 'TRANSCRIPT_CONFLICT' });
  expect(test.aiMessage.update).toHaveBeenCalledTimes(before ? 1 : 0);
  expect(test.aiMessage.create).toHaveBeenCalledTimes(before ? 0 : 1);
});

it('bounds retries and reports contention explicitly', async () => {
  const test = harness([], Infinity);
  await expect(test.run()).rejects.toMatchObject({ statusCode: 409, code: 'TRANSCRIPT_CONFLICT' });
  expect(test.transaction).toHaveBeenCalledTimes(4);
});

it('does not retry ambiguous commit errors', async () => {
  const error = { ...aborted, cause: { ...aborted.cause, originalCode: '08006' } };
  const test = harness([], 1, error);
  await expect(test.run()).rejects.toBe(error);
  expect(test.transaction).toHaveBeenCalledTimes(1);
});
