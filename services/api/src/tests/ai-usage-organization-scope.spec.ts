import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApiApp } from '../app.js';
import { TestApiStore } from './test-api-store.js';

const apps: Awaited<ReturnType<typeof buildApiApp>>[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

async function fixture() {
  const store = new TestApiStore();
  const app = await buildApiApp({ store, emailProvider: { send: async () => undefined } });
  apps.push(app);

  const member = await store.createUser({ email: 'member@example.test', name: 'Member', passwordHash: 'unused' });
  const outsider = await store.createUser({ email: 'outsider@example.test', name: 'Outsider', passwordHash: 'unused' });
  const first = await store.createOrganization({ name: 'First', slug: 'first', ownerUserId: member.id });
  const second = await store.createOrganization({ name: 'Second', slug: 'second', ownerUserId: member.id });
  const foreign = await store.createOrganization({ name: 'Foreign', slug: 'foreign', ownerUserId: outsider.id });
  await store.createSession({ userId: member.id, token: 'scope-session', expiresAt: new Date(Date.now() + 3600000) });

  for (const [index, org] of [first, second, foreign].entries()) {
    await store.recordAiCost({
      organizationId: org.id,
      provider: 'fixture',
      model: 'fixture',
      inputTokens: index + 1,
      outputTokens: 5,
      costCents: (index + 1) * 100,
      reason: 'scope fixture',
    });
  }

  const request = (query = '') =>
    app.inject({ method: 'GET', url: `/ai/usage${query}`, headers: { authorization: 'Bearer scope-session' } });

  const getFirst = (path: string) =>
    app.inject({
      method: 'GET',
      url: `/orgs/${first.id}/${path}`,
      headers: { authorization: 'Bearer scope-session' },
    });

  return { store, member, first, second, foreign, request, getFirst };
}

describe('AI usage organization selection', () => {
  it('selects the requested second organization, not the first accessible one', async () => {
    const { second, request } = await fixture();
    const response = await request(`?organizationId=${second.id}`);
    expect(response.statusCode).toBe(200);
    expect(response.json().usage).toMatchObject([{ organizationId: second.id, costCents: 200, inputTokens: 2 }]);
    expect(response.json().usage).toHaveLength(1);
  });

  it('does not fall back to another organization when the requested one is unauthorized', async () => {
    const { foreign, request } = await fixture();
    const response = await request(`?organizationId=${foreign.id}`);
    expect(response.statusCode).toBe(404);
    expect(response.json().usage).toBeUndefined();
  });

  it('still applies usage:read to an explicit organization', async () => {
    const { store, member, second, request } = await fixture();
    await store.addMember({ organizationId: second.id, userId: member.id, roleKey: 'no-permissions-fixture' });
    expect((await request(`?organizationId=${second.id}`)).statusCode).toBe(403);
  });

  it('retains unscoped compatibility and validates an empty explicit scope', async () => {
    const { first, request } = await fixture();
    expect((await request()).json().usage).toMatchObject([{ organizationId: first.id }]);
    expect((await request('?organizationId=')).statusCode).toBe(400);
  });
});

describe('Usage ledger and billing summary reads', () => {
  it('counts each in-range ID once on repeated reads, including equal amounts', async () => {
    const { store, first, request, getFirst } = await fixture();
    const [seed] = await store.listAiCosts(first.id);
    const from = '2025-01-10T00:00:00.000Z';
    const to = '2025-01-13T00:00:00.000Z';
    const ids: string[] = [];

    for (const day of [9, 11, 12, 14]) {
      const row = await store.recordAiCost({
        organizationId: first.id,
        provider: 'fixture',
        model: 'fixture',
        inputTokens: day,
        outputTokens: 3,
        costCents: 125,
        reason: 'window fixture',
      });
      store.aiCostLedger.set(row.id, { ...row, createdAt: new Date(Date.UTC(2025, 0, day)).toISOString() });

      if (day === 11 || day === 12) {
        ids.push(row.id);
      }
    }

    store.aiCostLedger.set(seed.id, { ...seed, createdAt: '2025-01-11T12:00:00.000Z' });
    ids.push(seed.id);

    const before = structuredClone(store.aiCostLedger);
    const totals = { messages: 3, inputTokens: 24, outputTokens: 11, costCents: 350 };
    const range = new URLSearchParams({ from, to });

    for (let pass = 0; pass < 2; pass++) {
      const detail = await request(`?organizationId=${first.id}&${range}`);
      expect(detail.statusCode).toBe(200);

      const { usage } = detail.json<{ usage: (typeof seed)[] }>();
      expect(usage.map((row) => row.id).sort()).toEqual([...ids].sort());
      expect(usage.reduce((sum, row) => sum + row.costCents, 0)).toBe(totals.costCents);

      const summary = await getFirst(`ai/cost-summary?${range}`);
      expect(summary.statusCode).toBe(200);
      expect(summary.json()).toMatchObject({
        organizationId: first.id,
        window: { from, to },
        totals,
        byProvider: { fixture: totals },
        byDay: {
          '2025-01-11': { messages: 2, costCents: 225 },
          '2025-01-12': { messages: 1, costCents: 125 },
        },
      });
      expect(store.aiCostLedger).toEqual(before);
    }
  });

  it('distinguishes an empty window and absent invoices from an unavailable ledger', async () => {
    const { store, first, request, getFirst } = await fixture();

    const range = 'from=2000-01-01T00:00:00Z&to=2000-01-02T00:00:00Z';
    const detail = () => request(`?organizationId=${first.id}&${range}`);
    const summary = () => getFirst(`ai/cost-summary?${range}`);
    const empty = await detail();
    expect(empty.statusCode).toBe(200);
    expect(empty.json().usage).toEqual([]);

    const zero = await summary();
    expect(zero.statusCode).toBe(200);
    expect(zero.json().totals).toEqual({ messages: 0, inputTokens: 0, outputTokens: 0, costCents: 0 });
    expect(zero.json().byDay).toEqual({});

    const invoices = await getFirst('billing/invoices');
    expect(invoices.statusCode).toBe(200);
    expect(invoices.json().invoices).toEqual([]);

    const read = vi.spyOn(store, 'listAiCosts').mockRejectedValue(new Error('fixture unavailable'));

    try {
      const failedDetail = await detail();
      expect(failedDetail.statusCode).toBe(500);
      expect(failedDetail.json()).not.toHaveProperty('usage');

      const failedSummary = await summary();
      expect(failedSummary.statusCode).toBe(500);
      expect(failedSummary.json()).not.toHaveProperty('totals');
    } finally {
      read.mockRestore();
    }
  });
});
