import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { expect, it, vi } from 'vitest';
import { buildApiApp } from './app.js';
import { HttpEmailProvider, type EmailMessage } from './email.js';
import { PrismaApiStore } from './prisma-store.js';
import { TestApiStore } from './tests/test-api-store.js';

it(
  'reports rejected verification mail and recovers password and OAuth accounts',
  () => checkAccountMail('delivery'),
  30000,
);
it(
  'coalesces simultaneous requests and accepts only the newest link once',
  () => checkAccountMail('concurrency'),
  30000,
);

async function checkAccountMail(scenario: 'delivery' | 'concurrency') {
  const socket = process.env.RECOVERY_TEST_SOCKET;

  if (socket) {
    expect(socket).toMatch(/^\/tmp\/connected\.[a-zA-Z0-9]+$/);
    vi.stubEnv('DATABASE_URL', 'postgresql://postgres@localhost/postgres?host=' + socket);
  }

  const store = socket ? new PrismaApiStore() : new TestApiStore();
  const id = randomUUID();
  const email = id + '@example.invalid';
  const oauthEmail = 'social-' + email;
  const inbox: EmailMessage[] = [];

  let offline = scenario === 'delivery';
  let rejected = 0;

  const transport = createServer(async (req, res) => {
    let body = '';

    for await (const chunk of req) {
      body += chunk;
    }
    res.setHeader('content-type', 'application/json');

    if (req.url === '/token') {
      return res.end(JSON.stringify({ access_token: 'fixture-only' }));
    }

    if (req.url === '/profile') {
      return res.end(JSON.stringify({ id, email: oauthEmail, email_verified: true, name: 'Synthetic' }));
    }

    if (req.url !== '/mail') {
      return res.writeHead(404).end('{}');
    }

    if (offline) {
      rejected++;
      return res.writeHead(503).end('{}');
    }

    inbox.push(JSON.parse(body));

    return res.writeHead(202).end('{}');
  });
  await new Promise<void>((resolve) => transport.listen(0, '127.0.0.1', resolve));

  const addr = transport.address();

  if (!addr || typeof addr === 'string') {
    throw Error();
  }

  const local = 'http://127.0.0.1:' + addr.port;
  const web = 'https://app.example.invalid';
  vi.stubEnv('APP_PUBLIC_URL', web);
  vi.stubEnv('EMAIL_FROM', 'fixture@example.invalid');
  vi.stubEnv('WORKSPACE_MANAGER_URL', 'https://workspace.example.invalid');
  vi.stubEnv('GOOGLE_CLIENT_ID', 'fixture');
  vi.stubEnv('GOOGLE_CLIENT_SECRET', 'synthetic-only');
  vi.stubEnv('GOOGLE_OAUTH_AUTHORIZATION_URL', local + '/authorize');
  vi.stubEnv('GOOGLE_TOKEN_URL', local + '/token');
  vi.stubEnv('GOOGLE_USERINFO_URL', local + '/profile');

  const app = await buildApiApp({
    store,
    isProduction: true,
    allowedOrigins: [web],
    emailProvider: new HttpEmailProvider(local + '/mail', ''),
    loggerStream: { write: () => undefined },
  });

  try {
    const url = await app.listen({ host: '127.0.0.1', port: 0 });

    const request = async (path: string, body?: object, session?: string) => {
      const response = await fetch(url + '/auth/' + path, {
        method: body ? 'POST' : 'GET',
        headers: {
          'accept-language': 'fr',
          ...(session ? { authorization: 'Bearer ' + session } : {}),
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      return {
        status: response.status,
        data: (await response.json()) as {
          token: string;
          user: { id: string };
          authorizationUrl: string;
          code?: string;
        },
      };
    };
    const link = (to: string, path: string) => {
      const message = inbox.at(-1)!;
      expect(message.to).toBe(to);

      const action = new URL(message.text.split('\n').find((line) => line.startsWith(web))!);
      expect(action.pathname).toBe('/' + path);
      expect(action.searchParams.get('lang')).toBe('fr');

      const token = action.searchParams.get('token')!;
      expect(Boolean(token)).toBe(true);

      return token;
    };
    const expire = async (kind: 'verify' | 'reset', userId: string) => {
      const expiresAt = new Date(0);

      if (store instanceof PrismaApiStore) {
        const query = { where: { userId, usedAt: null }, data: { expiresAt } };

        if (kind === 'verify') {
          await store.prisma.emailVerificationToken.updateMany(query);
        } else {
          await store.prisma.passwordResetToken.updateMany(query);
        }
      } else {
        const records = kind === 'verify' ? store.emailVerifications : store.passwordResets;

        for (const row of records.values()) {
          if (row.userId === userId && !row.usedAt) {
            row.expiresAt = expiresAt.toISOString();
          }
        }
      }
    };

    const account = await request('register', { email, password: 'fixture-before-only', name: 'Fixture' });
    expect(account.status).toBe(201);
    expect(account.data).not.toHaveProperty('verificationToken');

    const session = account.data.token;
    const userId = account.data.user.id;
    const resend = () => request('send-verification', {}, session);

    if (scenario === 'concurrency') {
      // Move only the issuance time outside the duplicate window, keeping both links unexpired.
      const age = async (kind: 'verify' | 'reset') => {
        const createdAt = new Date(Date.now() - 120_000);

        if (store instanceof PrismaApiStore) {
          const query = { where: { userId, usedAt: null }, data: { createdAt } };

          if (kind === 'verify') {
            await store.prisma.emailVerificationToken.updateMany(query);
          } else {
            await store.prisma.passwordResetToken.updateMany(query);
          }
        } else {
          const records = kind === 'verify' ? store.emailVerifications : store.passwordResets;

          for (const row of records.values()) {
            if (row.userId === userId) {
              row.createdAt = createdAt.toISOString();
            }
          }
        }
      };

      const initial = link(email, 'verify-email');
      await age('verify');

      const deliveries = await Promise.all([resend(), resend()]);
      expect.soft(deliveries.map((r) => r.status).sort()).toEqual([200, 429]);
      expect(deliveries.find((r) => r.status === 429)?.data.code).toBe('AUTH_VERIFICATION_RECENT');
      expect.soft(inbox.length).toBe(2);

      const latest = link(email, 'verify-email');
      const verify = (token: string) => request('verify-email', { token });
      expect.soft((await verify(initial)).status).toBe(400);
      expect
        .soft((await Promise.all([verify(latest), verify(latest)])).map((r) => r.status).sort())
        .toEqual([200, 400]);

      const reset = async (address: string) => {
        const result = await request('password-reset/request', { email: address });
        expect(result).toEqual({ status: 200, data: { accepted: true } });
      };
      await reset(email);

      const first = link(email, 'reset-password');
      await age('reset');

      const before = inbox.length;
      await Promise.all([reset(email), reset(email), reset('missing-' + email)]);
      expect.soft(inbox.length - before).toBe(1);

      const current = link(email, 'reset-password');

      const confirm = (token: string) =>
        request('password-reset/confirm', { token, password: 'fixture-concurrent-only' });
      expect.soft((await confirm(first)).status).toBe(400);
      expect.soft((await request('me', undefined, session)).status).toBe(200);
      expect
        .soft((await Promise.all([confirm(current), confirm(current)])).map((r) => r.status).sort())
        .toEqual([200, 400]);
      expect((await request('me', undefined, session)).status).toBe(401);

      return;
    }

    const failed = await resend();
    expect.soft(failed.status).toBe(503);
    expect.soft(failed.data.code).toBe('AUTH_VERIFICATION_UNAVAILABLE');
    expect.soft(failed.data).not.toHaveProperty('accepted');

    const verificationEvents = async () => {
      const where = { resourceId: userId, resourceType: 'user' };

      const events =
        store instanceof PrismaApiStore
          ? await store.prisma.auditLog.findMany({ where, select: { action: true } })
          : store.auditLogs.filter((entry) => entry.resourceId === userId && entry.resourceType === 'user');

      return events
        .map((entry) => entry.action)
        .filter((name) => name.startsWith('auth.email_verification.'))
        .sort();
    };
    expect(await verificationEvents()).toEqual(['auth.email_verification.send_failed']);
    expect(rejected).toBe(2);
    expect(inbox).toHaveLength(0);
    expect((await request('me', undefined, session)).data.user.id).toBe(userId);

    offline = false;
    expect((await resend()).data).toEqual({ accepted: true });

    const expired = link(email, 'verify-email');
    await expire('verify', userId);

    const verify = (token: string) => request('verify-email', { token });
    expect((await verify(expired)).data.code).toBe('AUTH_INVALID_VERIFICATION_TOKEN');
    expect((await resend()).data).toEqual({ accepted: true });

    const fresh = link(email, 'verify-email');
    expect((await verify(fresh)).data).toEqual({ verified: true });
    expect((await verify(fresh)).data.code).toBe('AUTH_INVALID_VERIFICATION_TOKEN');
    expect((await resend()).data).toEqual({ accepted: true, alreadyVerified: true });
    expect(inbox).toHaveLength(3);
    expect((await store.findUserById(userId))?.emailVerifiedAt).toBeTruthy();
    expect(await verificationEvents()).toEqual([
      'auth.email_verification.send',
      'auth.email_verification.send',
      'auth.email_verification.send_failed',
    ]);

    const reset = async (address: string) => {
      const result = await request('password-reset/request', { email: address });
      expect(result).toEqual({ status: 200, data: { accepted: true } });
    };
    offline = true;
    await reset('missing-' + email);
    await reset(email);
    expect(rejected).toBe(3);
    expect(inbox).toHaveLength(3);
    offline = false;

    const password = 'fixture-after-only';
    const confirm = (token: string) => request('password-reset/confirm', { token, password });
    await reset(email);

    const old = link(email, 'reset-password');
    await expire('reset', userId);
    expect((await confirm(old)).data.code).toBe('AUTH_INVALID_RESET_TOKEN');
    expect((await request('me', undefined, session)).status).toBe(200);

    const recover = async (address: string, original: string, owner: string) => {
      await reset(address);

      const token = link(address, 'reset-password');
      expect((await confirm(token)).data).toEqual({ reset: true });
      expect((await confirm(token)).data.code).toBe('AUTH_INVALID_RESET_TOKEN');
      expect((await request('me', undefined, original)).status).toBe(401);
      expect((await request('login', { email: address, password })).data.user.id).toBe(owner);
    };

    const previous = await request('login', { email, password: 'fixture-before-only' });
    expect(previous.status).toBe(200);
    await recover(email, session, userId);
    expect((await request('me', undefined, previous.data.token)).status).toBe(401);

    const start = await request('oauth/google/start');
    const state = new URL(start.data.authorizationUrl).searchParams.get('state');
    const social = await request('oauth/google/callback', { state, code: randomUUID() });
    expect(social.status).toBe(200);
    await recover(oauthEmail, social.data.token, social.data.user.id);
    expect(await store.listOAuthConnections(social.data.user.id)).toHaveLength(1);
  } finally {
    await app.close();
    transport.closeAllConnections();
    transport.close();

    if (store instanceof PrismaApiStore) {
      await store.prisma.$disconnect();
    }

    vi.unstubAllEnvs();
  }
}
