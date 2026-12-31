import { afterEach, describe, expect, it, vi } from 'vitest';
import { action } from './api.projects.$projectId.ide-panel.$panel';

function submit(request: Request) {
  return action({
    request,
    url: new URL(request.url),
    pattern: '/api/projects/:projectId/ide-panel/:panel',
    params: { projectId: 'demo', panel: 'collaborators' },
    context: {},
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it.each([
  ['guest@example.test', { email: 'guest@example.test' }, 201],
  ['user_guest', { userId: 'user_guest' }, 201],
  ['outside@example.test', { email: 'outside@example.test' }, 403],
  ['missing@example.test', { email: 'missing@example.test' }, 404],
] as const)(
  'forwards the collaborator identity and role for %s and preserves the outcome',
  async (userId, target, status) => {
    const origin = 'http://127.0.0.1:41982';
    vi.stubEnv('SAAS_API_URL', origin);

    const requests: unknown[] = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      requests.push([request.method, request.url, await request.json()]);

      return Response.json(status === 201 ? { collaborator: target } : { error: 'Denied' }, { status });
    });

    const request = new Request(origin + '/api/projects/demo/ide-panel/collaborators', {
      method: 'POST',
      headers: { cookie: 'vc_session=synthetic' },
      body: new URLSearchParams({ userId, roleKey: 'viewer' }),
    });

    const result = await submit(request).catch((error: unknown) => error);

    expect(requests).toEqual([['POST', origin + '/projects/demo/collaborators', { ...target, roleKey: 'viewer' }]]);

    if (status === 201) {
      expect(result).toMatchObject({ data: { ok: true } });
    } else {
      expect(result).toMatchObject({ init: { status }, data: { error: expect.any(String) } });
      expect(result).not.toMatchObject({ data: { ok: true } });
    }
  },
);

describe.each([
  ['fr', 'Impossible d’ajouter le collaborateur. Vérifiez l’adresse e-mail ou l’identifiant, puis réessayez.'],
  ['en', 'Unable to add the collaborator. Check the email address or ID and try again.'],
] as const)('collaborator errors in %s', (language, message) => {
  it.each([
    [403, 'DENIED'],
    [403, 'OTHER'],
    [404, 'UNAVAILABLE'],
    [404, undefined],
  ] as const)('returns only generic guidance for %i %s', async (status, code) => {
    const data = await submitFailure(Response.json({ code, error: 'internal detail' }, { status }), language);

    expect(data).toEqual({ error: message, code: 'PANEL_REQUEST_FAILED' });
  });
});

it('preserves the 429 quota response', async () => {
  const data = await submitFailure(Response.json({ code: 'QUOTA_EXCEEDED' }, { status: 429 }));

  expect(data).toEqual({ error: expect.stringContaining('limite'), code: 'PANEL_QUOTA_EXCEEDED' });
});

async function submitFailure(response: Response, language = 'fr') {
  const origin = 'http://127.0.0.1:41982';
  vi.stubEnv('SAAS_API_URL', origin);

  const send = vi.fn(async () => response);
  vi.stubGlobal('fetch', send);

  const request = new Request(origin + '/api/projects/demo/ide-panel/collaborators', {
    method: 'POST',
    headers: { cookie: 'vc_session=synthetic', 'Accept-Language': language },
    body: new URLSearchParams({ userId: 'guest@example.test', roleKey: 'viewer' }),
  });

  const result = await submit(request).catch((error: unknown) => error);

  expect(send).toHaveBeenCalledTimes(1);
  expect(result).toMatchObject({ init: { status: response.status } });

  return (result as { data: unknown }).data;
}
