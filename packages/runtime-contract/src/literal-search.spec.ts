import { describe, expect, it } from 'vitest';
import { createLiteralSearchMatcher } from './index.js';

describe('literal search in original UTF-16 coordinates', () => {
  it.each([
    ['İ target!', 'target', 2, 'target'],
    ['İİ🚀CAFÉ!', 'café', 4, 'CAFÉ'],
    ['İ🚀İ!', 'i\u0307🚀i\u0307', 0, 'İ🚀İ'],
    ['i\u0307!', 'İ', 0, 'i\u0307'],
    ['İ!', 'i', 0, 'İ'],
    ['İ!', '\u0307', 0, 'İ'],
    ['İ!', '', 0, ''],
    ['İΟΣ!', 'ος', 1, 'ΟΣ'],
    ['a.bİ', '.', 1, '.'],
  ] as const)('maps %s / %s to an original slice', (line, query, start, expected) => {
    const hit = createLiteralSearchMatcher(query)(line);
    expect(hit).toEqual({ start, length: expected.length });
    expect(line.slice(start, start + expected.length)).toBe(expected);
  });

  it('keeps case-sensitive and missing literals exact', () => {
    expect(createLiteralSearchMatcher('target', true)('İ TARGET')).toBeNull();
    expect(createLiteralSearchMatcher('i', true)('İ')).toBeNull();
    expect(createLiteralSearchMatcher('missing')('İ')).toBeNull();
  });
});
