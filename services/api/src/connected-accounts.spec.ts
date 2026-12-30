import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { expect, it, vi } from 'vitest';
import { buildApiApp } from './app.js';
import { PrismaApiStore } from './prisma-store.js';
import { TestApiStore } from './tests/test-api-store.js';

it('keeps a sign-in method through provider failures, reconnection and concurrent unlink', async () => {
  const suffix = randomUUID();

  let outcome = 'valid';
  let identity = suffix;

  const calls: string[] = [];

  const provider = createServer((req, res) => {
    const path = req.url!;
    calls.push(path);
    req.resume();

    const name = path.split('/')[1];
    const email = name + identity + '@example.invalid';
    res.setHeader('content-type', 'application/json');

    if (path.endsWith('/token')) {
      if (outcome === 'expired') {
        return res.writeHead(400).end('{}');
      }

      return res.end(JSON.stringify({ access_token: 'fixture-' + name }));
    }

    if (outcome === 'revoked') {
      return res.writeHead(401).end('{}');
    }

    if (path.endsWith('/emails')) {
      return res.end(JSON.stringify([{ email, primary: true, verified: true }]));
    }

    return res.end(JSON.stringify({ id: name + identity, email, email_verified: true, name: 'Fixture' }));
  });
  await new Promise<void>((resolve) => provider.listen(0, '127.0.0.1', resolve));

  const addr = provider.address();

  if (!addr || typeof addr === 'string') {
    throw Error();
  }

  const base = 'http://127.0.0.1:' + addr.port;

  for (const name of ['google', 'github']) {
    const prefix = name.toUpperCase();
    vi.stubEnv(prefix + '_CLIENT_ID', 'fixture-client');
    vi.stubEnv(prefix + '_CLIENT_SECRET', 'synthetic-only');
    vi.stubEnv(prefix + '_OAUTH_AUTHORIZATION_URL', base + '/' + name + '/authorize');
    vi.stubEnv(prefix + '_TOKEN_URL', base + '/' + name + '/token');
    vi.stubEnv(prefix + '_USERINFO_URL', base + '/' + name + '/profile');
  }
  vi.stubEnv('GITHUB_USERINFO_EMAILS_URL', base + '/github/emails');

  const socket = process.env.CONNECTED_ACCOUNT_TEST_SOCKET;

  if (socket) {
    expect(socket).toMatch(/^\/tmp\/connected\.[a-zA-Z0-9]+$/);
    vi.stubEnv('DATABASE_URL', 'postgresql://postgres@localhost/postgres?host=' + socket);
  }

  const store = socket ? new PrismaApiStore() : new TestApiStore();

  const app = await buildApiApp({
    store,
    emailProvider: { send: async () => undefined },
    loggerStream: { write: () => undefined },
  });

  try {
    const url = await app.listen({ port: 0, host: '127.0.0.1' });

    const request = async (path: string, token?: string, body?: object, method = body ? 'POST' : 'GET') => {
      const res = await fetch(url + path, {
        method,
        headers: {
          ...(token ? { authorization: 'Bearer ' + token } : {}),
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      return {
        status: res.status,
        data: (await res.json()) as {
          token: string;
          user: { id: string };
          connections: { provider: string }[];
          code?: string;
          deleted?: boolean;
          ready?: boolean;
          authorizationUrl: string;
          status?: string;
        },
      };
    };
    const oauth = async (name: string, session?: string) => {
      const start = await request('/auth/oauth/' + name + '/start');
      expect(start.data.ready).toBe(true);

      const state = new URL(start.data.authorizationUrl).searchParams.get('state');

      return request('/auth/oauth/' + name + (session ? '/link' : '/callback'), session, { state, code: randomUUID() });
    };

    const account = await oauth('github');
    expect(account.status).toBe(200);

    const session = account.data.token;
    const id = account.data.user.id;

    const list = async (token: string) => {
      const response = await request('/auth/connections', token);
      expect(response.status).toBe(200);

      return response.data.connections.map((item: { provider: string }) => item.provider).sort();
    };

    const unlink = (name: string, token = session) => request('/auth/connections/' + name, token, undefined, 'DELETE');
    expect(await list(session)).toEqual(['github']);

    const only = await unlink('github');
    expect.soft(only.status).toBe(400);
    expect.soft(only.data.code).toBe('LAST_LOGIN_METHOD');
    expect.soft(await list(session)).toEqual(['github']);
    expect((await oauth('github')).data.user.id).toBe(id);

    for (outcome of ['expired', 'revoked']) {
      const failed = await oauth('google', session);
      expect(failed.status).toBe(401);
      expect(await list(session)).toEqual(['github']);
    }
    outcome = 'valid';
    expect((await oauth('google', session)).status).toBe(200);
    expect((await oauth('google', session)).status).toBe(200);
    expect(await list(session)).toEqual(['github', 'google']);
    expect((await oauth('google')).data.user.id).toBe(id);

    for (const name of ['github', 'google']) {
      for (outcome of ['expired', 'revoked']) {
        expect((await oauth(name, session)).status).toBe(401);
        expect(await list(session)).toEqual(['github', 'google']);
      }
      outcome = 'valid';
      expect((await oauth(name, session)).status).toBe(200);
      expect((await oauth(name)).data.user.id).toBe(id);
    }
    await store.upsertLoginProviderConfig({ provider: 'google', enabled: false });

    try {
      expect((await unlink('github')).data.code).toBe('LAST_LOGIN_METHOD');
      expect(await list(session)).toEqual(['github', 'google']);
    } finally {
      await store.upsertLoginProviderConfig({ provider: 'google', enabled: true });
    }

    const password = 'fixture-password-only';
    const email = suffix + '@example.invalid';

    const other = await request('/auth/register', undefined, {
      email,
      password,
      name: 'Separate',
      organizationName: 'Other ' + suffix,
    });
    expect(other.status).toBe(201);
    expect(await list(other.data.token)).toEqual([]);
    expect((await unlink('google', other.data.token)).status).toBe(404);
    await store.addMember({
      userId: other.data.user.id,
      organizationId: (await store.listOrganizations(id))[0]!.id,
      roleKey: 'viewer',
    });
    expect(await list(other.data.token)).toEqual([]);
    expect((await unlink('github', other.data.token)).status).toBe(404);
    identity = randomUUID();
    expect((await oauth('github', other.data.token)).status).toBe(200);
    expect(await list(other.data.token)).toEqual(['github']);

    const duplicate = await Promise.all([unlink('github', other.data.token), unlink('github', other.data.token)]);
    expect(duplicate.map((r) => r.status).sort()).toEqual([200, 404]);
    expect(duplicate.filter((r) => r.data.deleted === true)).toHaveLength(1);
    expect(await list(other.data.token)).toEqual([]);
    expect((await request('/auth/login', undefined, { email, password })).data.user.id).toBe(other.data.user.id);
    identity = suffix;

    const results = await Promise.all([unlink('github'), unlink('google')]);
    expect.soft(results.map((r) => r.status).sort()).toEqual([200, 400]);

    const remaining = await list(session);
    expect(remaining).toHaveLength(1);

    const last = remaining[0]!;
    expect((await oauth(last)).data.user.id).toBe(id);
    identity = randomUUID();
    expect((await oauth(last, session)).status).toBe(200);
    expect((await unlink(last)).data.code).toBe('LAST_LOGIN_METHOD');
    expect(await list(session)).toHaveLength(2);

    const integration = await store.upsertUserConnection({
      userId: id,
      createdByUserId: id,
      provider: 'github',
      externalAccountId: suffix,
      externalAccountLabel: 'Fixture',
      accessTokenEncrypted: 'synthetic-only',
      scopes: [],
      tokenExpiresAt: new Date(0),
    });

    const path = '/api/account/connections';
    const revoke = path + '/' + integration.id + '/revoke';
    expect((await request(path, session)).data.connections).toMatchObject([
      { id: integration.id, tokenExpiresAt: new Date(0).toISOString() },
    ]);
    expect((await request(path, other.data.token)).data.connections).toEqual([]);
    expect((await request(revoke, other.data.token, {})).status).toBe(404);

    for (let attempt = 0; attempt < 2; attempt++) {
      expect((await request(revoke, session, {})).data.status).toBe('revoked');
      expect((await request(path, session)).data.connections).toMatchObject([
        { id: integration.id, status: 'revoked' },
      ]);
    }
    expect(await list(session)).toHaveLength(2);

    expect(calls).toContain('/github/emails');
    expect(calls).toContain('/google/profile');
  } finally {
    await app.close();
    provider.closeAllConnections();
    provider.close();

    if (store instanceof PrismaApiStore) {
      await store.prisma.$disconnect();
    }

    vi.unstubAllEnvs();
  }
}, 30000);
