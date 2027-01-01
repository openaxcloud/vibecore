import { describe, expect, it } from 'vitest';
import { estimateCents, MeasurementSum } from './usage-estimate.js';

describe('read-only category estimates', () => {
  it.each([
    [0, 0],
    [1e-15, 1],
    [3.99999999999, 4],
    [4.000000000000003, 4],
    [4.000000000001, 5],
    [4.01, 5],
  ])('normalizes %s cents to %s', (raw, expected) => {
    expect(estimateCents(raw)).toBe(expected);
  });

  it('retains the fractional measurements through the event limit', () => {
    const quantity = new MeasurementSum();

    for (let i = 1; i <= 2000; i++) {
      quantity.add(1 / 30);
      expect(estimateCents(quantity.value * 3)).toBe(Math.ceil(i / 10));
    }
  });
});
