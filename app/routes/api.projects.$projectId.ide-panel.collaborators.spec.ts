import { afterEach, expect, it, vi } from 'vitest';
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

const checkAccount = 'Vérifiez le compte et son appartenance à l’organisation avant de réessayer.';
const forbidden = 'Vous n’avez pas l’autorisation de charger ce panneau.';

it.each([
  [404, 'USER_NOT_FOUND', checkAccount],
  [403, 'COLLABORATOR_NOT_ORG_MEMBER', checkAccount],
  [403, 'RBAC_FORBIDDEN', forbidden],
  [403, 'USER_NOT_FOUND', forbidden],
  [404, 'ORG_NOT_FOUND', 'Les données demandées pour ce panneau sont introuvables.'],
  [429, 'QUOTA_EXCEEDED', expect.stringContaining('limite')],
] as const)('masks collaborator errors for %i %s without replay', async (status, code, message) => {
  const origin = 'http://127.0.0.1:41982';
  vi.stubEnv('SAAS_API_URL', origin);

  const send = vi.fn(async () => Response.json({ code, error: 'private@example.test' }, { status }));
  vi.stubGlobal('fetch', send);

  const request = new Request(origin + '/api/projects/demo/ide-panel/collaborators', {
    method: 'POST',
    headers: { cookie: 'vc_session=synthetic', 'Accept-Language': 'fr' },
    body: new URLSearchParams({ userId: 'guest@example.test', roleKey: 'viewer' }),
  });

  const result = await submit(request).catch((error: unknown) => error);

  expect(send).toHaveBeenCalledTimes(1);
  expect(result).toMatchObject({ init: { status } });
  expect((result as { data: unknown }).data).toEqual({
    error: message,
    code: status === 429 ? 'PANEL_QUOTA_EXCEEDED' : 'PANEL_REQUEST_FAILED',
  });
});
