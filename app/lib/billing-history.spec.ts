import { describe, expect, it } from 'vitest';
import { billingHistory } from './billing-history';

const cycle = { periodStart: '2026-03-01T00:00:00Z', periodEnd: '2026-04-01T00:00:00Z' };
const event = (createdAt: string) => ({ id: createdAt, createdAt, type: 'database.activeHours', quantity: 1 });

describe('billing history', () => {
  it('compares UTC instants at both boundaries and across daylight saving time', () => {
    const usage = [
      '2026-02-28T23:59:59.999Z',
      '2026-02-28T16:00:00-08:00',
      '2026-03-29T03:00:00+02:00',
      '2026-04-01T01:59:59.999+02:00',
      '2026-03-31T17:00:00-07:00',
    ].map(event);
    expect(billingHistory({ usage }, cycle)).toEqual({ status: 'complete', events: usage.slice(1, 4) });
  });

  it.each([null, 'invalid', '2026-03-01T00:00:00', cycle.periodEnd, '1970-01-01T00:00:00Z'])(
    'does not infer a cycle for %s',
    (periodStart) => {
      expect(billingHistory({ usage: [] }, { ...cycle, periodStart }).status).toBe('unavailable');
    },
  );

  it('rejects undated rows and treats legacy pages at the cap conservatively', () => {
    expect(billingHistory({ usage: [event('')] }, cycle).status).toBe('partial');

    const usage = Array.from({ length: 500 }, () => event(cycle.periodStart));
    expect(billingHistory({ usage }, cycle).status).toBe('partial');
    expect(billingHistory({ usage, usagePartial: false }, cycle).status).toBe('complete');
    expect(billingHistory({ usage, usagePartial: true }, cycle).status).toBe('partial');
  });
});
