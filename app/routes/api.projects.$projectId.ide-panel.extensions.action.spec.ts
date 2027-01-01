import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/*
 * The IDE Extensions panel (ProjectExtensionsPanel) IS the MCP marketplace: the
 * catalog it shows and the install/enable/disable/remove buttons it renders all
 * map to REAL McpInstall records (user/org-scoped), which also surface in the
 * MCP settings tab. This spec drives the route's own `action` with the exact
 * form fields the panel posts and mocks apiRequest at the module boundary so the
 * whole lifecycle round-trips through the real handler without a live backend,
 * proving:
 *   - install POSTs the catalog slug (+ a slug-derived alias) to /mcp/installs;
 *   - enable/disable PATCH the install's `enabled` flag by installId;
 *   - remove DELETEs the install by installId;
 *   - each action is reached only via the project-scoped route (tenant isolation
 *     is enforced by the /projects/:projectId/ide-panel/extensions authz gate);
 *   - missing required ids (slug / installId) 400 BEFORE any backend call;
 *   - an unknown extensionAction 400s rather than silently no-op'ing.
 */
const apiRequest = vi.fn();
const redisUrl = vi.fn();
const reserve = vi.fn();

vi.mock('~/lib/.server/web/rate-limit-redis.server', () => ({
  readRedisUrl: () => redisUrl(),
  getWebReferenceRateLimitRedis: async () => ({ eval: reserve }),
}));

vi.mock('~/lib/enterprise-api.server', async () => {
  const actual = await vi.importActual<typeof import('~/lib/enterprise-api.server')>('~/lib/enterprise-api.server');

  return {
    ...actual,
    apiRequest: (...args: unknown[]) => apiRequest(...args),
  };
});

function actionArgs(fields: Record<string, string>, projectId = 'proj-77') {
  const form = new FormData();
  form.set('mutationId', crypto.randomUUID());

  for (const [key, value] of Object.entries(fields)) {
    form.set(key, value);
  }

  return {
    request: new Request(`https://app.test/api/projects/${projectId}/ide-panel/extensions`, {
      method: 'POST',
      body: form,
    }),
    params: { projectId, panel: 'extensions' },
  } as any;
}

/* The action returns RR7's data() sentinel (aliased `json`); its body is on `.data`. */
function readJson(result: any): any {
  return result && typeof result === 'object' && 'data' in result ? result.data : result;
}

describe('ide-panel extensions action (MCP marketplace lifecycle round-trip)', () => {
  beforeEach(() => {
    redisUrl.mockReset().mockReturnValue('redis://fixture');
    reserve.mockReset().mockResolvedValue('OK');
  });

  it.each(['install', 'remove'])('fails closed without shared storage for %s', async (extensionAction) => {
    const { action } = await import('./api.projects.$projectId.ide-panel.$panel');
    redisUrl.mockReturnValue(undefined);
    apiRequest.mockResolvedValue({ install: { id: 'installed' } });

    const args = actionArgs({ extensionAction, extension: 'alpha', installId: 'installed' });
    await expect(action(args)).rejects.toMatchObject({
      init: { status: 503 },
      data: { code: 'EXTENSION_UNCONFIRMED' },
    });
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it('rejects an extension write without a mutation ID', async () => {
    const { action } = await import('./api.projects.$projectId.ide-panel.$panel');
    apiRequest.mockResolvedValue({ install: { id: 'installed' } });

    const args = actionArgs({ extension: 'alpha', mutationId: '' });
    await expect(action(args)).rejects.toMatchObject({
      init: { status: 400 },
      data: { code: 'EXTENSION_UNCONFIRMED' },
    });
    expect(apiRequest).not.toHaveBeenCalled();
  });

  afterEach(() => {
    apiRequest.mockReset();
  });

  it.each([
    ['en', 'install', 'POST', 'The extension change was rejected.'],
    ['en', 'remove', 'DELETE', 'The extension change was rejected.'],
    ['fr', 'install', 'POST', 'La modification de l’extension a été refusée.'],
    ['fr', 'remove', 'DELETE', 'La modification de l’extension a été refusée.'],
  ])('reports a %s %s conflict as a write failure without replay', async (locale, extensionAction, method, message) => {
    const args = actionArgs({ extensionAction, extension: 'alpha', installId: 'installed' });
    args.request.headers.set('Accept-Language', locale);
    apiRequest.mockRejectedValueOnce(new Response(null, { status: 409 }));

    const { action } = await import('./api.projects.$projectId.ide-panel.$panel');

    await expect(action(args)).rejects.toMatchObject({ init: { status: 409 }, data: { error: message } });
    expect(apiRequest).toHaveBeenCalledTimes(1);
    expect(apiRequest.mock.calls[0][2].method).toBe(method);
  });

  it.each(['install', 'remove', 'enable', 'disable'])(
    'does not confirm %s without an MCP receipt',
    async (extensionAction) => {
      const { action } = await import('./api.projects.$projectId.ide-panel.$panel');
      apiRequest.mockResolvedValueOnce({});

      const args = actionArgs({ extensionAction, extension: 'alpha', installId: 'installed' });
      await expect(action(args)).rejects.toMatchObject({
        init: { status: 502 },
        data: { code: 'EXTENSION_UNCONFIRMED' },
      });
      expect(apiRequest).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['install', 'remove'])('blocks concurrent and late transport replays of %s', async (extensionAction) => {
    const { action } = await import('./api.projects.$projectId.ide-panel.$panel');
    const fields = { extensionAction, extension: 'alpha', installId: 'installed', mutationId: crypto.randomUUID() };
    apiRequest.mockResolvedValue({ install: { id: 'installed' } });

    const seen = new Set<string>();
    reserve.mockImplementation(async (_script, _count, key: string) => {
      if (seen.has(key)) {
        return null;
      }

      seen.add(key);

      return 'OK';
    });

    const attempts = await Promise.allSettled([action(actionArgs(fields)), action(actionArgs(fields))]);
    expect(attempts.filter((entry) => entry.status === 'fulfilled')).toHaveLength(1);
    await expect(action(actionArgs(fields))).rejects.toMatchObject({ data: { code: 'EXTENSION_UNCONFIRMED' } });
    expect(apiRequest).toHaveBeenCalledTimes(1);
    await action(actionArgs({ ...fields, mutationId: crypto.randomUUID() }));
    expect(apiRequest).toHaveBeenCalledTimes(2);
  });

  it.each(['en', 'fr'])('distinguishes %s write quota from throttling', async (locale) => {
    const { action } = await import('./api.projects.$projectId.ide-panel.$panel');

    for (const remaining of ['0', '3']) {
      const args = actionArgs({ extensionAction: 'install', extension: 'alpha' });
      args.request.headers.set('Accept-Language', locale);
      apiRequest.mockRejectedValueOnce(
        new Response(null, { status: 429, headers: { 'x-ratelimit-remaining': remaining } }),
      );
      await expect(action(args)).rejects.toMatchObject({
        init: { status: 429 },
        data: {
          code: remaining === '0' ? 'PANEL_RATE_LIMITED' : 'PANEL_QUOTA_EXCEEDED',
          error: expect.stringMatching(remaining === '0' ? /Too many requests|Trop de requêtes/ : /quota/i),
        },
      });
    }
    expect(apiRequest).toHaveBeenCalledTimes(2);
  });

  it('uses one shared reservation and never retries locally when Redis fails', async () => {
    const { action } = await import('./api.projects.$projectId.ide-panel.$panel');
    const fields = { extensionAction: 'install', extension: 'alpha', mutationId: crypto.randomUUID() };
    redisUrl.mockReturnValue('redis://fixture');
    reserve.mockResolvedValueOnce('OK').mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('offline'));
    apiRequest.mockResolvedValue({ install: { id: 'installed' } });

    try {
      await action(actionArgs(fields));
      await expect(action(actionArgs(fields))).rejects.toMatchObject({ data: { code: 'EXTENSION_UNCONFIRMED' } });
      await expect(action(actionArgs({ ...fields, mutationId: crypto.randomUUID() }))).rejects.toMatchObject({
        data: { code: 'EXTENSION_UNCONFIRMED' },
      });
      expect(reserve.mock.calls[0]).toEqual([
        expect.stringContaining("'NX'"),
        1,
        expect.stringMatching(/^ide:extensions:mutation:/),
        120000,
      ]);
      expect(reserve.mock.calls[1]).toEqual(reserve.mock.calls[0]);
      expect(apiRequest).toHaveBeenCalledTimes(1);
    } finally {
      redisUrl.mockReset();
      reserve.mockReset();
    }
  });

  it('install: POSTs the catalog slug + a slug-derived alias to /mcp/installs and returns ok', async () => {
    apiRequest.mockResolvedValueOnce({ install: { id: 'inst-1' } });

    const { action } = await import('./api.projects.$projectId.ide-panel.$panel');
    const body = readJson(await action(actionArgs({ extensionAction: 'install', extension: 'GitHub MCP' })));

    expect(apiRequest).toHaveBeenCalledTimes(1);

    const [, url, init] = apiRequest.mock.calls[0];
    expect(url).toBe('/mcp/installs');
    expect(init.method).toBe('POST');

    const payload = JSON.parse(init.body);
    expect(payload.catalogEntrySlug).toBe('GitHub MCP');

    // Alias is sanitized from the slug: lowercased, non-[a-z0-9-_] collapsed to '-'.
    expect(payload.alias).toBe('github-mcp');
    expect(payload.config).toEqual({});

    expect(body).toEqual({ ok: true });
  });

  it('install: an explicit alias is still sanitized (alphanumeric/dash/underscore, <=64)', async () => {
    apiRequest.mockResolvedValueOnce({ install: { id: 'inst-2' } });

    const { action } = await import('./api.projects.$projectId.ide-panel.$panel');
    await action(actionArgs({ extensionAction: 'install', extension: 'slug-a', alias: 'My Cool Alias!!' }));

    const [, , init] = apiRequest.mock.calls[0];
    expect(JSON.parse(init.body).alias).toBe('my-cool-alias');
  });

  it('install: a blank slug 400s before touching the backend', async () => {
    const { action } = await import('./api.projects.$projectId.ide-panel.$panel');

    const thrown = await action(actionArgs({ extensionAction: 'install', extension: '   ' })).then(
      () => null,
      (error: unknown) => error,
    );

    expect((thrown as any)?.init?.status).toBe(400);
    expect((thrown as any)?.data).toEqual({ error: 'extension (catalog slug) is required' });
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it('enable: PATCHes { enabled: true } on the install by id', async () => {
    apiRequest.mockResolvedValueOnce({ install: { id: 'inst-3', enabled: true } });

    const { action } = await import('./api.projects.$projectId.ide-panel.$panel');
    const body = readJson(await action(actionArgs({ extensionAction: 'enable', installId: 'inst-3' })));

    const [, url, init] = apiRequest.mock.calls[0];
    expect(url).toBe('/mcp/installs/inst-3');
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(init.body)).toEqual({ enabled: true });

    expect(body).toEqual({ ok: true });
  });

  it('disable: PATCHes { enabled: false } on the install by id', async () => {
    apiRequest.mockResolvedValueOnce({ install: { id: 'inst-4', enabled: false } });

    const { action } = await import('./api.projects.$projectId.ide-panel.$panel');
    await action(actionArgs({ extensionAction: 'disable', installId: 'inst-4' }));

    const [, url, init] = apiRequest.mock.calls[0];
    expect(url).toBe('/mcp/installs/inst-4');
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(init.body)).toEqual({ enabled: false });
  });

  it('enable/disable/remove: a blank installId 400s before touching the backend', async () => {
    const { action } = await import('./api.projects.$projectId.ide-panel.$panel');

    for (const extensionAction of ['enable', 'disable', 'remove'] as const) {
      apiRequest.mockReset();

      const thrown = await action(actionArgs({ extensionAction, installId: '  ' })).then(
        () => null,
        (error: unknown) => error,
      );

      expect((thrown as any)?.init?.status).toBe(400);
      expect((thrown as any)?.data).toEqual({ error: 'installId is required' });
      expect(apiRequest).not.toHaveBeenCalled();
    }
  });

  it('remove: DELETEs the install by (url-encoded) id', async () => {
    apiRequest.mockResolvedValueOnce({ install: { id: 'inst 5/weird' } });

    const { action } = await import('./api.projects.$projectId.ide-panel.$panel');
    const body = readJson(await action(actionArgs({ extensionAction: 'remove', installId: 'inst 5/weird' })));

    const [, url, init] = apiRequest.mock.calls[0];
    expect(url).toBe('/mcp/installs/inst%205%2Fweird');
    expect(init.method).toBe('DELETE');

    expect(body).toEqual({ ok: true });
  });

  it('rejects an unknown extensionAction with a 400 rather than silently no-op-ing', async () => {
    const { action } = await import('./api.projects.$projectId.ide-panel.$panel');

    const thrown = await action(actionArgs({ extensionAction: 'frobnicate', installId: 'inst-6' })).then(
      () => null,
      (error: unknown) => error,
    );

    expect((thrown as any)?.init?.status).toBe(400);
    expect((thrown as any)?.data).toEqual({ error: 'unsupported extensionAction: frobnicate' });
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it('defaults a missing extensionAction to install (the marketplace card default)', async () => {
    apiRequest.mockResolvedValueOnce({ install: { id: 'inst-7' } });

    const { action } = await import('./api.projects.$projectId.ide-panel.$panel');
    await action(actionArgs({ extension: 'slug-default' }));

    const [, url, init] = apiRequest.mock.calls[0];
    expect(url).toBe('/mcp/installs');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body).catalogEntrySlug).toBe('slug-default');
  });

  it('lifecycle: install -> disable -> enable -> remove each hits the real MCP endpoint in order', async () => {
    apiRequest
      .mockResolvedValueOnce({ install: { id: 'inst-life' } })
      .mockResolvedValueOnce({ install: { id: 'inst-life', enabled: false } })
      .mockResolvedValueOnce({ install: { id: 'inst-life', enabled: true } })
      .mockResolvedValueOnce({ install: { id: 'inst-life' } });

    const { action } = await import('./api.projects.$projectId.ide-panel.$panel');

    await action(actionArgs({ extensionAction: 'install', extension: 'lifecycle-slug' }));
    await action(actionArgs({ extensionAction: 'disable', installId: 'inst-life' }));
    await action(actionArgs({ extensionAction: 'enable', installId: 'inst-life' }));
    await action(actionArgs({ extensionAction: 'remove', installId: 'inst-life' }));

    expect(apiRequest.mock.calls.map((call) => [call[1], call[2]?.method])).toEqual([
      ['/mcp/installs', 'POST'],
      ['/mcp/installs/inst-life', 'PATCH'],
      ['/mcp/installs/inst-life', 'PATCH'],
      ['/mcp/installs/inst-life', 'DELETE'],
    ]);
  });
});

describe('Extensions loader availability', () => {
  afterEach(() => {
    apiRequest.mockReset();
  });

  async function readWithInstalls(response: unknown) {
    apiRequest.mockImplementation(async (_, path) =>
      path === '/mcp/installs' ? response : { project: { id: 'fixture' }, items: [], envVars: [] },
    );

    const { loader } = await import('./api.projects.$projectId.ide-panel.$panel');

    const result = await loader({
      request: new Request('https://app.test/api/projects/fixture/ide-panel/extensions'),
      params: { projectId: 'fixture', panel: 'extensions' },
    } as Parameters<typeof loader>[0]);

    return readJson(result);
  }

  it.each([{}, { installs: null }, { installs: {} }])(
    'keeps an unavailable list retryable instead of confirming removal for %j',
    async (response) => {
      expect(await readWithInstalls(response)).toMatchObject({
        status: 'error',
        data: null,
        error: { retryable: true },
      });
    },
  );

  it('accepts an explicitly empty list after removing the last extension', async () => {
    expect(await readWithInstalls({ installs: [] })).toMatchObject({ data: { mcpInstalls: [] } });
  });

  it.each(['/mcp/catalog?limit=100', '/mcp/installs', '/projects/fixture/env-vars'])(
    'reports a failed read instead of an empty marketplace when %s returns 503',
    async (failedPath) => {
      apiRequest.mockImplementation(async (_, path) => {
        if (path === failedPath) {
          throw new Response(null, { status: 503 });
        }

        return { project: { id: 'fixture' }, items: [], installs: [], envVars: [] };
      });

      const { loader } = await import('./api.projects.$projectId.ide-panel.$panel');

      const result = await loader({
        request: new Request('https://app.test/api/projects/fixture/ide-panel/extensions'),
        params: { projectId: 'fixture', panel: 'extensions' },
      } as Parameters<typeof loader>[0]);

      expect(readJson(result)).toMatchObject({ status: 'error', data: null, error: { retryable: true } });
    },
  );
});
