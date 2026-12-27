import { afterEach, expect, it, vi } from 'vitest';
import { action } from './api.vercel-deploy';

vi.mock('~/lib/connectors/connector-token.server', () => ({ preferredConnectorToken: async () => 'synthetic' }));

afterEach(() => vi.unstubAllGlobals());

it.each([
  ['other', 502],
  [undefined, 502],
  ['expected', 200],
])('requires the polled deployment identity before accepting READY (%s)', async (id, expectedStatus) => {
  const transport = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);

    if (url.endsWith('/projects/prj_test')) {
      return Response.json({ id: 'prj_test', name: 'example' });
    }

    if (url.endsWith('/v13/deployments')) {
      return Response.json({ id: 'expected' });
    }

    if (url.endsWith('/deployments/expected')) {
      return Response.json({ id, readyState: 'READY', url: 'example.invalid' });
    }

    throw new Error('Unexpected request');
  });
  vi.stubGlobal('fetch', transport);

  const request = new Request('http://localhost/api/vercel-deploy', {
    method: 'POST',
    body: JSON.stringify({ projectId: 'prj_test', chatId: 'test', files: { 'index.html': 'synthetic' } }),
  });

  const response = await action({ request } as Parameters<typeof action>[0]);
  expect(response.status).toBe(expectedStatus);
  expect((await response.json()).success === true).toBe(expectedStatus === 200);
  expect(transport.mock.calls.filter(([url]) => String(url).endsWith('/v13/deployments'))).toHaveLength(1);
});
