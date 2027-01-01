export type HistoryEvent = {
  id: string;
  type: string;
  quantity: number;
  metadata?: { gibMonths?: number; hours?: number };
  createdAt?: string;
};

// Only absolute instants are safe during both SSR and hydration.
function instant(value?: string | null) {
  return value && /T.*(?:Z|[+-]\d{2}:\d{2})$/u.test(value) ? Date.parse(value) : NaN;
}

export function billingHistory(
  billing: { usage: HistoryEvent[]; usagePartial?: boolean },
  credits: { periodStart?: string | null; periodEnd?: string | null },
) {
  const start = instant(credits.periodStart);
  const end = instant(credits.periodEnd);

  if (!(start > 0 && end > start)) {
    return { events: [], status: 'unavailable' as const };
  }

  let partial = billing.usagePartial ?? billing.usage.length >= 500;

  const events = billing.usage.filter((event) => {
    const time = instant(event.createdAt);

    if (!Number.isFinite(time)) {
      partial = true;
      return false;
    }

    return time >= start && time < end;
  });

  return { events, status: partial ? ('partial' as const) : ('complete' as const) };
}
