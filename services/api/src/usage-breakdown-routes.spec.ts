import { hashPassword } from '@vibecore/auth';
import { describe, expect, it } from 'vitest';

import { buildApiApp } from './app.js';
import type { EmailProvider } from './email.js';
import { meterDatabaseStorage, meterObjectStorage } from './metering-service.js';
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

    // One deployment slice.
    await store.recordUsageEvent({ organizationId: org.id, type: 'deployment.compute', quantity: 1 });

    // One settled agent checkpoint at 42 cents.
    const cp = await store.createAgentCheckpoint({ organizationId: org.id, buildTier: 'power' });
    await store.completeAgentCheckpoint({ id: cp.id, status: 'COMPLETED', creditCents: 42 });

    const res = await app.inject({
      method: 'GET',
      url: `/orgs/${org.id}/usage/breakdown`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(200);

    const body = res.json();

    const byKey = Object.fromEntries(body.categories.map((c: { key: string }) => [c.key, c]));

    // Agent = real settled checkpoint cost.
    expect(byKey.agent).toMatchObject({ quantity: 1, costCents: 42 });

    // Compute units are exact; 3600 CU × $3.20/M = 1.152¢ → ceil 2.
    expect(byKey.compute).toMatchObject({ quantity: 3600, costCents: 2 });

    // Object storage 5 GiB-months × $0.03 = 15¢.
    expect(byKey.objectStorage).toMatchObject({ quantity: 5, costCents: 15 });

    // DB storage 2 GiB-months × $0.03 = 6¢.
    expect(byKey.database).toMatchObject({ quantity: 2, costCents: 6 });

    expect(body.totalCents).toBe(42 + 2 + 15 + 6);
    expect(body.currency).toBeNull();
    expect(byKey.agent.currency).toBeNull();
    expect(byKey.objectStorage.currency).toBe('USD');
    expect(typeof body.periodStart).toBe('string');
    expect(body.creditsEnabled).toBe(false);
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

  it('keeps forty daily fractions at four cents per storage category', async () => {
    const { app, store, org, token } = await setup();
    const input = { organizationId: org.id, nowMs: Date.now(), shadow: true };

    for (let slice = 1; slice <= 41; slice++) {
      await meterObjectStorage(store, { ...input, gibMonths: 1 / 30 });
      await meterDatabaseStorage(store, { ...input, billableGib: 1, monthFraction: 1 / 30 });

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
    const input = { organizationId: org.id, nowMs: Date.now(), shadow: true };
    const object = await meterObjectStorage(store, { ...input, gibMonths: 1 / 30 });
    const database = await meterDatabaseStorage(store, { ...input, billableGib: 1, monthFraction: 1 / 30 });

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
    expect(body.totalCents).toBe(object.costCents + database.costCents);
    expect(body.categories.slice(-2)).toEqual([
      expect.objectContaining({ quantity: 1 / 30, costCents: 1 }),
      expect.objectContaining({ quantity: 1 / 30, costCents: 1 }),
    ]);
    expect((await store.listUsageEvents(org.id)).map((event) => event.quantity)).toEqual([1, 1]);

    // Two slices of the same resource still total less than a cent.
    await meterObjectStorage(store, { ...input, gibMonths: 1 / 30 });
    expect((await read()).totalCents).toBe(2);
    await meterObjectStorage(store, { ...input, classAOps: 2000 });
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
