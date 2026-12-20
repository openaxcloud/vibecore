import { createHmac, randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { buildApiApp } from '../app.js';
import { PrismaApiStore } from '../prisma-store.js';
import { baseDeDonneesJoignable } from './base-de-donnees-joignable.js';

const hasDb = await baseDeDonneesJoignable();
afterEach(() => vi.unstubAllEnvs());

it.skipIf(!hasDb).each([
  { enabled: 'false', older: 'subscription' },
  { enabled: 'true', older: 'subscription' },
  { enabled: 'false', older: 'checkout without mode' },
  { enabled: 'false', older: 'checkout subscription mode' },
])('keeps the newest concurrent activation with $older and credits enabled=$enabled', async ({ enabled, older }) => {
  const key = randomUUID();
  vi.stubEnv('STRIPE_WEBHOOK_SECRET', key);
  vi.stubEnv('BILLING_CREDITS_ENABLED', enabled);
  const store = new PrismaApiStore();
  const app = await buildApiApp({ store, emailProvider: { async send() {} } });
  try {
    const user = await store.createUser({ email: key + '@example.test', passwordHash: 'fixture' });
    const org = await store.createOrganization({ name: 'Subscription test', slug: key, ownerUserId: user.id });
    const organizationId = org.id;
    const externalId = 'sub_' + key;
    const locks = vi.spyOn(store, 'withSerializedMutation');
    async function deliver(planKey: string, created: number, checkout = false) {
      const metadata = { organizationId, planKey };
      const object = checkout
        ? {
            id: 'cs_' + key,
            subscription: externalId,
            payment_status: 'paid',
            ...(older === 'checkout subscription mode' ? { mode: 'subscription' } : {}),
            metadata,
          }
        : { id: externalId, status: 'active', metadata };
      const body = JSON.stringify({
        id: key + planKey,
        created,
        livemode: false,
        type: checkout ? 'checkout.session.completed' : 'customer.subscription.updated',
        data: { object },
      });
      const timestamp = Math.floor(Date.now() / 1000);
      const signature = createHmac('sha256', key)
        .update(timestamp + '.' + body)
        .digest('hex');
      return app.inject({
        method: 'POST',
        url: '/billing/stripe/webhook',
        payload: body,
        headers: { 'content-type': 'application/json', 'stripe-signature': `t=${timestamp},v1=${signature}` },
      });
    }
    const results = await Promise.all([deliver('team', 200), deliver('pro', 100, older !== 'subscription')]);
    expect(results.map((result) => result.statusCode)).toEqual([200, 200]);
    expect(locks.mock.calls.map(([lock]) => lock)).toEqual(Array(2).fill(`stripe-subscription:${externalId}`));
    expect(await store.getSubscription(organizationId)).toMatchObject({
      externalId,
      planKey: 'team',
      status: 'ACTIVE',
    });
    expect(await store.prisma.subscription.count({ where: { externalId } })).toBe(1);
    expect(await store.prisma.stripeEvent.count({ where: { organizationId } })).toBe(2);
    expect(await store.prisma.creditWallet.count({ where: { organizationId } })).toBe(0);
    expect(await store.prisma.creditLedger.count({ where: { organizationId } })).toBe(0);
    expect(await store.prisma.usageEvent.count({ where: { organizationId, type: 'billing.invoice.paid' } })).toBe(0);
  } finally {
    await app.close();
    await store.prisma.$disconnect();
  }
});
