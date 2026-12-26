import { expect, it } from 'vitest';
import { publicationSelection } from './publication-selection';

const a = { id: 'A', status: 'READY', url: 'https://old.example.test' } as const;
const b = { id: 'B', status: 'BUILDING' } as const;

const select = (query: string, rows: readonly (typeof a | typeof b)[] = [a, b], verified = true) =>
  publicationSelection(new URLSearchParams(query), rows, verified);

it('selects only the exact row, preserving pending status', () => {
  expect(select('publication=B')).toBe(b);
  expect(select('publication=A', [b, a])).toBe(a);
});
it('does not trust the URL, a cached payload or another workspace', () => {
  expect(select('publication=B', [a, b], false)).toBeNull();
  expect(select('publication=B', [a])).toBeNull();
  expect(select('publication=B', [a, b, b])).toBeNull();
});
it.each([
  '',
  'publication=',
  'publication=A&publication=B',
  'publication=A&publication=A',
  'publication=%20A',
  'publication=https://old.example.test',
])('requires a choice for ambiguous or invalid selection %s', (query) => {
  expect(select(query)).toBeNull();
});
it('does not replace a missing receipt with the only previous deployment', () => {
  expect(select('publication=', [a])).toBeNull();
  expect(select('', [a])).toBeUndefined();
});
