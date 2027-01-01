// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { loader } from './api.projects.$projectId.connectivity';

afterEach(() => {
  vi.unstubAllGlobals();
});

function check() {
  const request = new Request('http://localhost/api/projects/beta/connectivity', {
    headers: { cookie: 'vc_session=synthetic-local-only' },
  });

  return loader({
    request,
    params: { projectId: 'beta' },
    context: {},
    url: new URL(request.url),
    pattern: '/api/projects/:projectId/connectivity',
  });
}

it('checks the current session and returns only the matching project id without caching it', async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ project: { id: 'beta', name: 'Internal' } }));

  vi.stubGlobal('fetch', fetch);

  const result = await check();

  expect(fetch.mock.calls[0][0]).toMatch(/\/projects\/beta$/);
  expect(fetch.mock.calls[0][1].headers.get('authorization')).toBe('Bearer synthetic-local-only');
  expect(result.headers.get('cache-control')).toContain('no-store');
  expect(await result.json()).toEqual({ projectId: 'beta' });
});

it('rejects an unrelated project even on HTTP 200', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ project: { id: 'alpha' } })));
  expect((await check()).status).toBe(502);
});

it('preserves denied access', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ error: 'Forbidden' }, { status: 403 })));
  await expect(check()).rejects.toMatchObject({ status: 403 });
});
