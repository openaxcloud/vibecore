import { hashPassword } from '@vibecore/auth';
import { describe, expect, it } from 'vitest';

import { buildApiApp } from './app.js';
import type { EmailProvider } from './email.js';
import { meterDatabaseCompute, meterDatabaseStorage, meterDeployment, meterObjectStorage } from './metering-service.js';
import { TestApiStore } from './tests/test-api-store.js';

class QuietEmailProvider implements EmailProvider {
  async send() {
    throw new Error('Unexpected email in a read-only usage test');
  }
}

async function setup() {
  const store = new TestApiStore();
  const app = await buildApiApp({ store, emailProvider: new QuietEmailProvider() });

  const user = await store.createUser({
    email: 'usage@example.com',
    name: 'Usage User',
    passwordHash: hashPassword('password123'),
  });

  const org = await store.createOrganization({ name: 'Usage Org', slug: 'usage-org', ownerUserId: user.id });
  await store.createSession({ userId: user.id, token: 'usage-token', expiresAt: new Date(Date.now() + 3600_000) });

  return { app, store, org, token: 'usage-token' };
}

describe('GET /orgs/:orgId/usage/breakdown', () => {
  it('aggregates spend + quantity per resource category for the period', async () => {
    const { app, store, org, token } = await setup();

    // Workspace compute: 3600 compute units over 10 minutes.
    await store.recordUsageEvent({
      organizationId: org.id,
      type: 'workspaces.runtimeMinutes',
      quantity: 10,
      metadata: { computeUnits: 3600 },
    });

    // Object storage: 5 GiB-months.
    await store.recordUsageEvent({
      organizationId: org.id,
      type: 'storage.objectGiBMonths',
      quantity: 5,
      metadata: { gibMonths: 5 },
    });

    // Database storage: 2 GiB-months.
    await store.recordUsageEvent({
      organizationId: org.id,
      type: 'database.storageGiBMonths',
      quantity: 2,
      metadata: { gibMonths: 2 },
    });

    const res = await app.inject({
      method: 'GET',
      url: `/orgs/${org.id}/usage/breakdown`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(200);

    const body = res.json();

    const byKey = Object.fromEntries(body.categories.map((c: { key: string }) => [c.key, c]));

    expect(byKey.agent).toMatchObject({ quantity: 0, costCents: 0 });

    // Compute units are exact; 3600 CU × $3.20/M = 1.152¢ → ceil 2.
    expect(byKey.compute).toMatchObject({ quantity: 3600, costCents: 2 });

    // Object storage 5 GiB-months × $0.03 = 15¢.
    expect(byKey.objectStorage).toMatchObject({ quantity: 5, costCents: 15 });

    // DB storage 2 GiB-months × $0.03 = 6¢.
    expect(byKey.database).toMatchObject({ quantity: 2, costCents: 6 });

    expect(body.totalCents).toBe(2 + 15 + 6);
    expect(body.currency).toBe('USD');
    expect(byKey.agent.currency).toBeNull();
    expect(byKey.objectStorage.currency).toBe('USD');
    expect(typeof body.periodStart).toBe('string');
    expect(body.creditsEnabled).toBe(false);
    await app.close();
  });

  it('reads the wallet currency only when a wallet exists', async () => {
    const { app, store, org, token } = await setup();

    const read = async () =>
      (
        await app.inject({
          method: 'GET',
          url: `/orgs/${org.id}/credits`,
          headers: { authorization: `Bearer ${token}` },
        })
      ).json();

    expect((await read()).currency).toBeNull();
    expect(await store.getCreditWallet(org.id)).toBeUndefined();

    const wallet = await store.ensureCreditWallet(org.id);

    expect((await read()).currency).toBe('usd');
    wallet.currency = 'eur';
    expect((await read()).currency).toBe('eur');
    await app.close();
  });

  it.each(['database', 'deployment', 'object storage', 'database storage', 'pending', 'mixed currencies'])(
    'withholds unreliable totals for %s without changing the meter records',
    async (scenario) => {
      const { app, store, org, token } = await setup();
      const input = { organizationId: org.id, nowMs: Date.now(), shadow: true };

      try {
        if (scenario === 'database') {
          const result = await meterDatabaseCompute(store, { ...input, hours: 0.5, cpuMillicores: 1000, ramMb: 1024 });
          expect(result.costCents).toBe(12);
        } else if (scenario === 'deployment') {
          const result = await meterDeployment(store, { ...input, kind: 'static', egressGib: 1 });
          expect(result.costCents).toBe(10);
        } else if (scenario === 'object storage') {
          await meterObjectStorage(store, { ...input, gibMonths: 1 / 30 });
        } else if (scenario === 'database storage') {
          await meterDatabaseStorage(store, { ...input, billableGib: 1, monthFraction: 1 / 30 });
        } else {
          const cp = await store.createAgentCheckpoint({ organizationId: org.id, buildTier: 'power' });

          if (scenario === 'mixed currencies') {
            await store.completeAgentCheckpoint({ id: cp.id, status: 'COMPLETED', creditCents: 42 });
            await store.recordUsageEvent({
              organizationId: org.id,
              type: 'workspaces.runtimeMinutes',
              quantity: 10,
              metadata: { computeUnits: 3600 },
            });
          }
        }

        const response = await app.inject({
          method: 'GET',
          url: `/orgs/${org.id}/usage/breakdown`,
          headers: { authorization: `Bearer ${token}` },
        });
        expect(response.statusCode).toBe(200);
        expect(response.json()).toMatchObject({ partial: true, totalCents: null, currency: null, categories: [] });

        for (const event of await store.listUsageEvents(org.id)) {
          expect(event.metadata ?? {}).not.toHaveProperty('hours');
          expect(event.metadata ?? {}).not.toHaveProperty('gibMonths');
        }
      } finally {
        await app.close();
      }
    },
  );

  it('keeps forty daily fractions at four cents per storage category', async () => {
    const { app, store, org, token } = await setup();

    for (let slice = 1; slice <= 41; slice++) {
      for (const type of ['storage.objectGiBMonths', 'database.storageGiBMonths']) {
        await store.recordUsageEvent({ organizationId: org.id, type, quantity: 1, metadata: { gibMonths: 1 / 30 } });
      }

      if (slice < 39) {
        continue;
      }

      const response = await app.inject({
        method: 'GET',
        url: `/orgs/${org.id}/usage/breakdown`,
        headers: { authorization: `Bearer ${token}` },
      });

      const cents = slice === 41 ? 5 : 4;

      expect(response.json()).toMatchObject({ currency: 'USD', totalCents: 2 * cents, partial: false });
      expect(response.json().categories.slice(-2)).toEqual([
        expect.objectContaining({ currency: 'USD', costCents: cents }),
        expect.objectContaining({ currency: 'USD', costCents: cents }),
      ]);
    }
    await app.close();
  });

  it('uses exact storage slices and rounds only their estimates, leaving quota quantities intact', async () => {
    const { app, store, org, token } = await setup();

    const recordObject = (gibMonths: number, classAOps = 0) =>
      store.recordUsageEvent({
        organizationId: org.id,
        type: 'storage.objectGiBMonths',
        quantity: Math.ceil(gibMonths),
        metadata: { gibMonths, classAOps },
      });

    await recordObject(1 / 30);
    await store.recordUsageEvent({
      organizationId: org.id,
      type: 'database.storageGiBMonths',
      quantity: 1,
      metadata: { gibMonths: 1 / 30 },
    });

    const read = async () =>
      (
        await app.inject({
          method: 'GET',
          url: `/orgs/${org.id}/usage/breakdown`,
          headers: { authorization: `Bearer ${token}` },
        })
      ).json();

    const body = await read();

    expect(body).toMatchObject({ partial: false, totalCents: 2 });
    expect(body.categories.slice(-2)).toEqual([
      expect.objectContaining({ quantity: 1 / 30, costCents: 1 }),
      expect.objectContaining({ quantity: 1 / 30, costCents: 1 }),
    ]);
    expect((await store.listUsageEvents(org.id)).map((event) => event.quantity)).toEqual([1, 1]);

    // Two slices of the same resource still total less than a cent.
    await recordObject(1 / 30);
    expect((await read()).totalCents).toBe(2);
    await recordObject(0, 2000);
    expect((await read()).totalCents).toBe(3);

    await store.recordUsageEvent({ organizationId: org.id, type: 'database.storageGiBMonths', quantity: 1 });
    expect(await read()).toMatchObject({ partial: true, totalCents: null, categories: [] });
    await app.close();
  });

  it('distinguishes 499, 500 and 501 checkpoints without presenting a truncated sum', async () => {
    const { app, store, org, token } = await setup();

    for (let count = 1; count <= 501; count++) {
      const checkpoint = await store.createAgentCheckpoint({ organizationId: org.id, buildTier: 'power' });
      await store.completeAgentCheckpoint({ id: checkpoint.id, status: 'COMPLETED', creditCents: 1 });

      if (count < 499) {
        continue;
      }

      const response = await app.inject({
        method: 'GET',
        url: `/orgs/${org.id}/usage/breakdown`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.json()).toMatchObject({ partial: count > 500, totalCents: count > 500 ? null : count });
    }
    await app.close();
  });

  it('signals the billing page and breakdown limits independently', async () => {
    const { app, store, org, token } = await setup();

    for (let count = 1; count <= 2001; count++) {
      await store.recordUsageEvent({
        organizationId: org.id,
        type: 'workspaces.runtimeMinutes',
        quantity: 1,
        metadata: { computeUnits: 1 },
      });

      if (![500, 501, 2000, 2001].includes(count)) {
        continue;
      }

      const path = count <= 501 ? 'billing' : 'usage/breakdown';

      const response = await app.inject({
        method: 'GET',
        url: `/orgs/${org.id}/${path}`,
        headers: { authorization: `Bearer ${token}` },
      });

      if (count <= 501) {
        expect(response.json().usage).toHaveLength(500);
        expect(response.json().usagePartial).toBe(count > 500);
      } else {
        expect(response.json().partial).toBe(count > 2000);
        expect(response.json().totalCents).toBe(count > 2000 ? null : 1);
      }
    }
    await app.close();
  });

  it('requires usage:read (401 without auth)', async () => {
    const { app, org } = await setup();
    const res = await app.inject({ method: 'GET', url: `/orgs/${org.id}/usage/breakdown` });
    expect(res.statusCode).toBe(401);
  });

  it('returns empty categories (no events) without erroring', async () => {
    const { app, org, token } = await setup();

    const res = await app.inject({
      method: 'GET',
      url: `/orgs/${org.id}/usage/breakdown`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().totalCents).toBe(0);
    expect(res.json().categories).toHaveLength(5);
  });
});
