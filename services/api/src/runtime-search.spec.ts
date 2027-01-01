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
    expect(search.scanLine('a', 1, 'x'.repeat(501))).toBe(true);
    expect(search.matches).toHaveLength(500);

    const empty = createRuntimeSearch('', {});
    empty.scanLine('a', 1, 'abc');
    expect(empty.matches).toEqual([]);
    expect(() => createRuntimeSearch('[', { isRegex: true })).toThrow();
  });

  it.each([false, true])('stops at the exact UTF-8 JSON array budget (regex %s)', (isRegex) => {
    const path = 'é/"file';
    const line = '😀\t\\\u0000xxx';
    const first = { path, lineNumber: 9, line, startColumn: 6, endColumn: 7 };
    const second = { ...first, startColumn: 7, endColumn: 8 };
    const budget = Buffer.byteLength(JSON.stringify([first, second]));
    const exact = createRuntimeSearch('x', { isRegex }, budget);

    expect(exact.scanLine(path, 9, line)).toBe(true);
    expect(exact.matches).toEqual([first, second]);

    const short = createRuntimeSearch('x', { isRegex }, budget - 1);
    expect(short.scanLine(path, 9, line)).toBe(true);
    expect(short.scanLine('a', 1, 'x')).toBe(true);
    expect(short.matches).toEqual([first]);
  });

  it('shares the response budget across files and omits a row that would overflow it', () => {
    const row = { path: 'a', lineNumber: 1, line: 'x', startColumn: 1, endColumn: 2 };
    const budget = Buffer.byteLength(JSON.stringify([row, { ...row, path: 'b' }]));
    const search = createRuntimeSearch('x', {}, budget - 1);

    expect(search.scanLine('a', 1, 'x')).toBe(false);
    expect(search.scanLine('b', 1, 'x')).toBe(true);
    expect(search.matches).toEqual([row]);

    const tiny = createRuntimeSearch('x', {}, 3);
    expect(tiny.scanLine('a', 1, 'x')).toBe(true);
    expect(tiny.matches).toEqual([]);
  });

  it('advances past empty matches including the end of a line', () => {
    const search = createRuntimeSearch('x*', { isRegex: true, resultLimit: 8 });
    search.scanLine('a', 1, '😀xx');

    const starts = search.matches.map((m) => m.startColumn);
    expect(starts).toEqual(loadRe2() ? [1, 3, 5] : [1, 2, 3, 5]);
  });
});
