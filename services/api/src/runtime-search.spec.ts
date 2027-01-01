import { describe, expect, it } from 'vitest';
import { createRuntimeSearch, loadRe2 } from './runtime-search.js';

describe('runtime file search', () => {
  it('returns non-overlapping literal ranges in HTTP columns and treats punctuation literally', () => {
    const search = createRuntimeSearch('a.a', {});
    search.scanLine('a', 1, '😀A.a.a axa a.a');
    expect(search.matches.map(({ startColumn, endColumn }) => [startColumn, endColumn])).toEqual([
      [3, 6],
      [13, 16],
    ]);
  });

  it('resets the regex for each line and stops in the middle of a line', () => {
    const search = createRuntimeSearch('v[0-9]+', { isRegex: true, caseSensitive: true, resultLimit: 3 });
    expect(search.scanLine('a', 1, 'V1 v2v333')).toBe(false);
    expect(search.scanLine('a', 2, 'v4 v5')).toBe(true);
    expect(search.scanLine('b', 1, 'v6')).toBe(true);
    expect(search.matches.map((m) => [m.lineNumber, m.startColumn, m.endColumn])).toEqual([
      [1, 4, 6],
      [1, 6, 10],
      [2, 1, 3],
    ]);
  });

  it('bounds dense matches and ignores an empty query', () => {
    const search = createRuntimeSearch('x', {});
    expect(search.scanLine('a', 1, 'x'.repeat(20000))).toBe(true);
    expect(search.matches).toHaveLength(500);

    const empty = createRuntimeSearch('', {});
    empty.scanLine('a', 1, 'abc');
    expect(empty.matches).toEqual([]);
    expect(() => createRuntimeSearch('[', { isRegex: true })).toThrow();
  });

  it('advances past empty matches including the end of a line', () => {
    const search = createRuntimeSearch('x*', { isRegex: true, resultLimit: 8 });
    search.scanLine('a', 1, '😀xx');

    const starts = search.matches.map((m) => m.startColumn);
    expect(starts).toEqual(loadRe2() ? [1, 3, 5] : [1, 2, 3, 5]);
  });
});
