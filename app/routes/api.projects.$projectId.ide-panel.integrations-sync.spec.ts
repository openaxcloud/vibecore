import { createServer, type Server } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { action, loader } from './api.projects.$projectId.ide-panel.$panel';

/*
 * Real BFF and apiRequest transport; loopback API state is an explicit fixture.
 * No provider, client data, database, credential validation or production proof.
 */
let server: Server;
let state: Record<string, unknown>;
let calls: Array<{ path: string; method: string }>;
let denyRead: boolean;
let deleteFailure: { status: number; code: string } | undefined;
let fixtureToken: string | undefined;
let secretKeys: string[];

const originalFetch = globalThis.fetch;

const initial = {
  integrations: { github: { connected: true, status: 'error', lastSync: '2020-01-01T00:00:00.000Z' } },
  webhooks: [],
  apiKeys: [],
  eventStreams: [],
};

beforeEach(async () => {
  state = structuredClone(initial);
  calls = [];
  denyRead = false;
  secretKeys = [];
  deleteFailure = undefined;
  fixtureToken = undefined;
  server = createServer(async (request, response) => {
    const path = request.url ?? '';
    const method = request.method ?? 'GET';
    calls.push({ path, method });
    response.setHeader('content-type', 'application/json');

    if (path === '/projects/proj-fixture/env-vars') {
      if (method === 'GET') {
        if (denyRead) {
          response.writeHead(403).end(JSON.stringify({ error: 'Forbidden' }));
        } else {
          response.end(
            JSON.stringify({ envVars: [{ key: 'VIBECORE_INTEGRATIONS_STATE', value: JSON.stringify(state) }] }),
          );
        }

        return;
      }

      if (method === 'PUT') {
        let body = '';

        for await (const chunk of request) {
          body += String(chunk);
        }
        state = JSON.parse(JSON.parse(body).value);
        response.end('{}');

        return;
      }
    }

    if (path === '/projects/proj-fixture/secrets' && method !== 'GET') {
      let body = '';

      for await (const chunk of request) {
        body += String(chunk);
      }

      const { key, value } = JSON.parse(body);
      secretKeys.push(key);

      if (method === 'DELETE') {
        if (deleteFailure) {
          response.writeHead(deleteFailure.status).end(JSON.stringify({ code: deleteFailure.code }));
        } else {
          fixtureToken = undefined;
          response.end('{}');
        }

        return;
      }

      if (method === 'PUT') {
        fixtureToken = value;
        response.end('{}');

        return;
      }
    }

    if (method === 'GET') {
      response.end(JSON.stringify(path === '/projects/proj-fixture' ? { project: { id: 'proj-fixture' } } : {}));
      return;
    }

    response.writeHead(500).end(JSON.stringify({ error: 'Unexpected fixture mutation' }));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));

  const address = server.address();

  if (!address || typeof address === 'string') {
    throw new Error('Missing loopback address');
  }

  const origin = `http://127.0.0.1:${address.port}`;
  vi.stubEnv('SAAS_API_URL', origin);
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));

    if (url.origin !== origin) {
      throw new Error('External HTTP forbidden');
    }

    return originalFetch(input, init);
  });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await new Promise<void>((done) => {
    server.close(() => done());
    server.closeAllConnections();
  });
  expect(server.listening).toBe(false);
});

function args(language: string, fields?: Record<string, string>, jsonBody = false) {
  return {
    request: new Request('http://app.local/api/projects/proj-fixture/ide-panel/integrations', {
      method: fields ? 'POST' : 'GET',
      headers: {
        cookie: `vc_session=fixture-not-a-real-credential; ecode_lang=${language}`,
        'accept-language': language,
        ...(fields ? { 'content-type': jsonBody ? 'application/json' : 'application/x-www-form-urlencoded' } : {}),
      },
      ...(fields ? { body: jsonBody ? JSON.stringify(fields) : new URLSearchParams(fields) } : {}),
    }),
    params: { projectId: 'proj-fixture', panel: 'integrations' },
    context: {},
  };
}

function unpack(value: unknown) {
  return value as { data: Record<string, any>; init?: { status?: number; headers?: Headers } };
}

for (const language of ['en', 'fr']) {
  describe(`integration Sync ${language}`, () => {
    for (const integrationId of ['github', 'GitHub', 'GITHUB', ' github ']) {
      for (const jsonBody of [false, true]) {
        it(`rejects legacy GitHub connect ${integrationId} JSON=${jsonBody} before any credential write`, async () => {
          const result = unpack(
            await action(
              args(language, { intent: 'connect', integrationId, apiToken: 'synthetic-not-a-credential' }, jsonBody),
            ),
          );
          expect(result.init?.status).toBe(409);
          expect(result.data).toMatchObject({ ok: false, code: 'GITHUB_ACCOUNT_VERIFICATION_REQUIRED' });
          expect(calls).toEqual([{ path: '/projects/proj-fixture/env-vars', method: 'GET' }]);
          expect(state).toEqual(initial);
          expect(JSON.stringify(result.data)).not.toContain('synthetic-not-a-credential');
        });
      }
    }

    for (const jsonBody of [false, true]) {
      it(`rejects ${jsonBody ? 'JSON' : 'form'} Sync before any write and preserves existing state`, async () => {
        const result = unpack(await action(args(language, { intent: 'sync', integrationId: 'github' }, jsonBody)));
        expect(result.init?.status).toBe(503);
        expect(result.data).toMatchObject({ ok: false, code: 'INTEGRATION_SYNC_UNAVAILABLE' });
        expect(result.data.error).toMatch(language === 'fr' ? /synchronisation.*indisponible/i : /sync.*unavailable/i);
        expect(result.data.error).not.toMatch(/retry|réessay/i);
        expect(calls).toEqual([{ path: '/projects/proj-fixture/env-vars', method: 'GET' }]);
        expect(state).toEqual(initial);
      });
    }
    it('exposes an unavailable capability without rewriting historical records', async () => {
      const result = unpack(await loader(args(language)));
      expect(result.data.data.integrationSync).toEqual({ available: false, code: 'INTEGRATION_SYNC_UNAVAILABLE' });
      expect(result.data.data.integrationsState).toEqual(initial);
      expect(state).toEqual(initial);
      expect(calls.every((call) => call.method === 'GET')).toBe(true);
    });
  });
  describe(`webhook delivery metrics ${language}`, () => {
    it('records endpoint configuration without inventing delivery success', async () => {
      const result = unpack(
        await action(
          args(language, {
            intent: 'create-webhook',
            name: 'Fixture endpoint',
            url: 'https://fixture.invalid/hook',
            events: 'deploy.success, deploy.fail',
          }),
        ),
      );
      expect(result.data).toEqual({ ok: true });

      const webhooks = state.webhooks as Array<Record<string, unknown>>;
      expect(webhooks).toHaveLength(1);
      expect(webhooks[0]).toMatchObject({
        name: 'Fixture endpoint',
        url: 'https://fixture.invalid/hook',
        events: ['deploy.success', 'deploy.fail'],
        active: true,
      });
      expect(webhooks[0].id).toEqual(expect.any(String));
      expect(webhooks[0].createdAt).toEqual(expect.any(String));
      expect(webhooks[0]).not.toHaveProperty('successRate');
      expect(calls).toEqual([
        { path: '/projects/proj-fixture/env-vars', method: 'GET' },
        { path: '/projects/proj-fixture/env-vars', method: 'PUT' },
      ]);
    });
    it('declares metrics unavailable without rewriting a historical fabricated rate', async () => {
      const historical = { id: 'old', successRate: 100, active: true };
      state.webhooks = [historical];

      const result = unpack(await loader(args(language)));
      expect(result.data.data.webhookDeliveryMetrics).toEqual({
        available: false,
        code: 'WEBHOOK_DELIVERY_METRICS_UNAVAILABLE',
      });
      expect(result.data.data.integrationsState.webhooks).toEqual([historical]);
      expect(state.webhooks).toEqual([historical]);
      expect(calls.every((call) => call.method === 'GET')).toBe(true);
    });
  });
}

describe('webhook configuration boundaries', () => {
  it('uses the same API-compatible key to store and remove a signing secret', async () => {
    const fields = { intent: 'create-webhook', url: 'http://127.0.0.1/example', secret: 'synthetic' };
    await action(args('en', fields));

    const [{ id }] = state.webhooks as Array<{ id: string }>;
    expect(secretKeys).toHaveLength(1);
    expect(secretKeys[0]).toMatch(/^INTEGRATION_WEBHOOK_SECRET_[A-Z0-9_]+$/);
    expect(JSON.stringify(state)).not.toContain(fields.secret);

    await action(args('en', { intent: 'delete-webhook', webhookId: id }));
    expect(secretKeys).toEqual([secretKeys[0], secretKeys[0]]);
    expect(state.webhooks).toEqual([]);
  });

  it('removes a legacy unsigned UUID without touching a project secret', async () => {
    const id = '014e5b0c-6352-4aa1-9b6d-8ed22950a1d7';
    state.webhooks = [{ id }];
    await action(args('fr', { intent: 'delete-webhook', webhookId: id }));
    expect(secretKeys).toEqual([]);
    expect(state.webhooks).toEqual([]);
  });

  it('rejects an unknown webhook before touching secrets or saving state', async () => {
    const fields = { intent: 'delete-webhook', webhookId: 'UNRELATED' };
    const result = unpack(await action(args('en', fields)).catch((error: unknown) => error));
    expect(result.init?.status).toBe(404);
    expect(secretKeys).toEqual([]);
    expect(calls.every((call) => call.method === 'GET')).toBe(true);
  });

  it('preserves the upstream permission refusal for endpoint creation', async () => {
    denyRead = true;

    const result = unpack(
      await action(args('en', { intent: 'create-webhook', url: 'https://fixture.invalid/hook' })).catch(
        (error: unknown) => error,
      ),
    );
    expect(result.init?.status).toBe(403);
    expect(state).toEqual(initial);
    expect(calls).toEqual([{ path: '/projects/proj-fixture/env-vars', method: 'GET' }]);
  });
  it('changes only activation when toggling an existing configuration', async () => {
    const historical = { id: 'old', successRate: 100, active: true, url: 'https://fixture.invalid/hook' };
    state.webhooks = [historical];

    const result = unpack(await action(args('en', { intent: 'toggle-webhook', webhookId: 'old', active: 'false' })));
    expect(result.data).toEqual({ ok: true });
    expect(state.webhooks).toEqual([{ ...historical, active: false }]);
    expect(calls).toEqual([
      { path: '/projects/proj-fixture/env-vars', method: 'GET' },
      { path: '/projects/proj-fixture/env-vars', method: 'PUT' },
    ]);
  });
});

describe('Sync boundaries and non-Sync behavior', () => {
  it('keeps missing integration validation', async () => {
    const result = unpack(await action(args('en', { intent: 'sync' })).catch((error: unknown) => error));
    expect(result.init?.status).toBe(400);
    expect(result.data.code).toBe('INTEGRATION_REQUIRED');
    expect(calls.every((call) => call.method === 'GET')).toBe(true);
    expect(state).toEqual(initial);
  });
  it('retains the upstream permission refusal before exposing capability', async () => {
    denyRead = true;

    const result = unpack(
      await action(args('en', { intent: 'sync', integrationId: 'github' })).catch((error: unknown) => error),
    );
    expect(result.init?.status).toBe(403);
    expect(state).toEqual(initial);
    expect(calls.every((call) => call.method === 'GET')).toBe(true);
  });
  it('connecting a new configuration does not fabricate a successful synchronization date', async () => {
    const result = unpack(await action(args('en', { intent: 'connect', integrationId: 'gitlab' })));
    expect(result.data).toEqual({ ok: true });
    expect((state.integrations as Record<string, unknown>).gitlab).not.toHaveProperty('lastSync');
    expect((state.integrations as Record<string, unknown>).github).toEqual(initial.integrations.github);
    expect(calls).toEqual([
      { path: '/projects/proj-fixture/env-vars', method: 'GET' },
      { path: '/projects/proj-fixture/env-vars', method: 'PUT' },
    ]);
  });
  it('reconnecting preserves any old timestamp without advancing it', async () => {
    await action(args('en', { intent: 'connect', integrationId: 'github' }));
    expect((state.integrations as Record<string, { lastSync?: string }>).github.lastSync).toBe(
      initial.integrations.github.lastSync,
    );
  });
});

describe('local integration configuration', () => {
  it('stores the supplied fixture without reporting provider verification', async () => {
    const result = unpack(
      await action(args('en', { intent: 'connect', integrationId: 'gitlab', apiToken: 'fixture' })),
    );
    expect(result.data).toEqual({ ok: true });
    expect(fixtureToken).toBe('fixture');
    expect(state.integrations).toMatchObject({ gitlab: { configured: true, connected: false, status: 'unverified' } });
    expect(JSON.stringify(state)).not.toContain('"fixture"');

    expect(unpack(await action(args('en', { intent: 'disconnect', integrationId: 'gitlab' }))).data).toEqual({
      ok: true,
    });
    expect(fixtureToken).toBeUndefined();
    expect(state.integrations).toMatchObject({ gitlab: { configured: false, connected: false } });
  });

  for (const fields of [
    { intent: 'disconnect', integrationId: 'gitlab' },
    { intent: 'delete-webhook', webhookId: 'hook' },
  ] as Record<string, string>[]) {
    it.each([
      [500, 'STORAGE_UNAVAILABLE'],
      [404, 'PROJECT_NOT_FOUND'],
      [404, 'PROJECT_SECRET_NOT_FOUND'],
    ] as const)(fields.intent + ' handles %i %s', async (status, code) => {
      state.integrations = { gitlab: { configured: true } };
      state.webhooks = [{ id: 'hook' }];

      const before = structuredClone(state);
      deleteFailure = { status, code };

      const result = unpack(await action(args('fr', fields)).catch((error: unknown) => error));

      if (code === 'PROJECT_SECRET_NOT_FOUND') {
        expect(result.data).toEqual({ ok: true });
        expect(state).not.toEqual(before);
      } else {
        expect(result.init?.status).toBeGreaterThanOrEqual(400);
        expect(result.data.ok).not.toBe(true);
        expect(state).toEqual(before);
        expect(calls.some((call) => call.method === 'PUT')).toBe(false);
      }
    });
  }
});
