import { expect, it } from 'vitest';
import { envEditAfterDelete } from './env-edit-after-delete';

const row = { key: 'FIXTURE', scope: 'preview', fromRow: true };

it('clears only the unchanged row after confirmed deletion', () => {
  expect(envEditAfterDelete(row, row, 'FIXTURE', 'preview', true)).toBeNull();
  expect(envEditAfterDelete(row, row, 'OTHER', 'preview', true)).toBe(row);
  expect(envEditAfterDelete(row, row, 'FIXTURE', 'production', true)).toBe(row);

  for (const result of [false, undefined, { ok: true }]) {
    expect(envEditAfterDelete(row, row, 'FIXTURE', 'preview', result)).toBe(row);
  }
});

it('preserves a draft modified before submission or reselected during readback', () => {
  const draft = { key: row.key, scope: row.scope };
  const newer = { ...row };

  expect(envEditAfterDelete(draft, draft, 'FIXTURE', 'preview', true)).toBe(draft);
  expect(envEditAfterDelete(newer, row, 'FIXTURE', 'preview', true)).toBe(newer);
  expect(envEditAfterDelete(newer, null, 'FIXTURE', 'preview', true)).toBe(newer);
});
