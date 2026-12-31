import { afterEach, describe, expect, it, vi } from 'vitest';
import { toResponse } from '~/lib/test/rr7-data';

/*
 * The IDE posts here when a preview becomes ready; the route proxies to the API's
 * server-side capture trigger. apiRequest is mocked at the module boundary so the
 * proxy behaviour is exercised without a live backend.
 */
const apiRequest = vi.fn();

vi.mock('~/lib/enterprise-api.server', async () => {
  const actual = await vi.importActual<typeof import('~/lib/enterprise-api.server')>('~/lib/enterprise-api.server');

  return { ...actual, apiRequest: (...args: unknown[]) => apiRequest(...args) };
});

function actionArgs(url: string | null, projectId = 'proj-42') {
  const form = new URLSearchParams();

  if (url !== null) {
    form.set('url', url);
  }

  return {
    request: new Request(`https://app.test/api/projects/${projectId}/thumbnail/refresh`, {
      method: 'POST',
      body: form,
    }),
    params: { projectId },
  } as any;
}

function readData(result: any): any {
  return result && typeof result === 'object' && 'data' in result ? result.data : result;
}

describe('thumbnail refresh (preview-ready) proxy action', () => {
  afterEach(() => {
    apiRequest.mockReset();
  });

  it('forwards the preview url to the project-scoped capture trigger', async () => {
    apiRequest.mockResolvedValueOnce({ scheduled: true, enabled: true });

    const { action } = await import('./api.projects.$projectId.thumbnail.refresh');
    const body = readData(await action(actionArgs('https://ws-1.preview.e-code.ai/')));

    const [, url, init] = apiRequest.mock.calls[0];
    expect(url).toBe('/projects/proj-42/thumbnail/refresh');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ url: 'https://ws-1.preview.e-code.ai/' });
    expect(body).toEqual({ ok: true, status: 'pending', reason: 'deadline', enabled: true });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it.each([
    { status: 'stored' },
    { status: 'skipped', reason: 'recent-success' },
    { status: 'skipped', reason: 'failure-cooldown' },
    { status: 'pending', reason: 'in-flight' },
    { status: 'pending', reason: 'storage-unconfirmed' },
    { status: 'failed', reason: 'capture-error' },
  ])('preserves observed backend outcome $status/$reason', async (result) => {
    apiRequest.mockResolvedValueOnce({ ...result, enabled: true });

    const { action } = await import('./api.projects.$projectId.thumbnail.refresh');
    expect(readData(await action(actionArgs('https://preview.test/')))).toEqual({ ok: true, enabled: true, ...result });
  });

  it('reports transport timeout as pending, never a failed or stored write', async () => {
    apiRequest.mockRejectedValueOnce(new DOMException('timeout', 'TimeoutError'));

    const { action } = await import('./api.projects.$projectId.thumbnail.refresh');
    const result = await action(actionArgs('https://preview.test/'));
    expect(result.init.status).toBe(202);
    expect(readData(result)).toEqual({ ok: true, enabled: true, status: 'pending', reason: 'deadline' });
  });

  it('400s a missing url without calling the backend', async () => {
    const { action } = await import('./api.projects.$projectId.thumbnail.refresh');
    const result = await action(actionArgs(null));
    const response = toResponse(result) as Response;

    expect(response.status).toBe(400);
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it.each([null, JSON.stringify({ code: 'PROJECT_NOT_FOUND' })])(
    'does not label an unrelated 404 as disabled (%s)',
    async (body) => {
      apiRequest.mockRejectedValueOnce(new Response(body, { status: 404 }));

      const { action } = await import('./api.projects.$projectId.thumbnail.refresh');
      const response = toResponse(await action(actionArgs('https://preview.test/'))) as Response;

      expect(response.status).toBe(404);
      expect(await response.json()).not.toHaveProperty('enabled');
    },
  );

  it('preserves the legacy disabled response for explicit feature unavailability', async () => {
    apiRequest.mockRejectedValueOnce(new Response(JSON.stringify({ code: 'FEATURE_NOT_ENABLED' }), { status: 404 }));

    const { action } = await import('./api.projects.$projectId.thumbnail.refresh');
    const result = await action(actionArgs('https://ws-1.preview.e-code.ai/'));

    expect(result.init.status).toBe(404);
    expect(readData(result)).toEqual({ ok: false, enabled: false });
  });
});
