import { afterEach, expect, it, vi } from 'vitest';
import { action } from './api.projects.$projectId.ide-panel.$panel';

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
    const result = await action({ request, params: { projectId: 'demo', panel: 'collaborators' }, context: {} }).catch(
      (error: unknown) => error,
    );

    expect(requests).toEqual([['POST', origin + '/projects/demo/collaborators', { ...target, roleKey: 'viewer' }]]);

    if (status === 201) {
      expect(result).toMatchObject({ data: { ok: true } });
    } else {
      expect(result).toMatchObject({ init: { status }, data: { error: expect.any(String) } });
      expect(result).not.toMatchObject({ data: { ok: true } });
    }
  },
);
