import { expect, it } from 'vitest';
import { equalResourceQuantities, equalResourceQuantity } from './resource-quantities.js';

it.each([
  ['3072Mi', '3Gi', true],
  ['1000m', '1', true],
  ['1536Mi', '1610612736', true],
  ['123e3', '123k', true],
  ['1Gi', '1G', false],
  ['999m', '1', false],
  ['9007199254740993', '9007199254740992', false],
  ['1.1.0', '1.1.0', false],
  ['1MB', '1MB', false],
  ['1 Mi', '1Mi', false],
  ['1e999999', '1e999999', false],
  [1, '1', false],
] as const)('compares resource values %s and %s exactly', (a, b, expected) => {
  expect(equalResourceQuantity(a, b)).toBe(expected);
});

it('compares every named request or limit including ephemeral storage', () => {
  const expected = { cpu: '1000m', memory: '3072Mi', 'ephemeral-storage': '2048Mi' };
  const observed = { cpu: '1', memory: '3Gi', 'ephemeral-storage': '2Gi' };
  expect(equalResourceQuantities(observed, expected)).toBe(true);
  expect(equalResourceQuantities({ ...observed, 'ephemeral-storage': '2G' }, expected)).toBe(false);
  expect(equalResourceQuantities({ ...observed, extra: '1' }, expected)).toBe(false);
  expect(equalResourceQuantities({ cpu: '1', memory: '3Gi' }, expected)).toBe(false);
});
