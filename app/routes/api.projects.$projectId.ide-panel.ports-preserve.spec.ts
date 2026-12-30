import { createServer } from 'node:http';
import { expect, it, vi } from 'vitest';
import { action, loader } from './api.projects.$projectId.ide-panel.$panel';

it.each(['fr', 'en'])('keeps private ports across a failed read, retry and reload (%s)', async (language) => {
  let failure = 503;
  let writes = 0;
  let stored = JSON.stringify({ primaryPort: 3000, visibility: { 3000: 'private' } });

  const server = createServer(async (req, res) => {
    res.setHeader('content-type', 'application/json');

    if (req.url === '/projects/demo/env-vars') {
      if (req.method === 'GET') {
        if (failure) {
          res.writeHead(failure).end(JSON.stringify({ error: 'Unavailable' }));
        } else {
          res.end(JSON.stringify({ envVars: [{ key: 'VIBECORE_PORTS_STATE', value: stored }] }));
        }

        return;
      }

      if (req.method === 'PUT') {
        let body = '';

        for await (const chunk of req) {
          body += String(chunk);
        }
        stored = JSON.parse(body).value;
        writes++;
        res.end('{}');

        return;
      }
    }

    res.end(JSON.stringify({ project: { id: 'demo' }, ports: [{ port: 5173, ready: true }] }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  const address = server.address();

  if (!address || typeof address === 'string') {
    throw new Error('missing test port');
  }

  const url = 'http://127.0.0.1:' + address.port;
  const original = globalThis.fetch;
  vi.stubEnv('SAAS_API_URL', url);
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    if (new URL(input instanceof Request ? input.url : String(input)).origin !== url) {
      throw new Error('outside test server');
    }

    return original(input, init);
  });

  function args(fields?: Record<string, string>) {
    return {
      request: new Request(url + '/api/projects/demo/ide-panel/ports', {
        method: fields ? 'POST' : 'GET',
        headers: { cookie: 'vc_session=synthetic; ecode_lang=' + language, 'accept-language': language },
        body: fields ? new URLSearchParams(fields) : undefined,
      }),
      params: { projectId: 'demo', panel: 'ports' },
      context: {},
    };
  }

  const change = async (fields = { intent: 'set-primary', port: '5173' } as Record<string, string>) => {
    try {
      return await action(args(fields));
    } catch (error) {
      return error;
    }
  };

  try {
    for (const status of [503, 403]) {
      failure = status;

      const rejected = await change();
      expect(writes).toBe(0);
      expect(rejected).toMatchObject({ init: { status }, data: { error: expect.any(String) } });
      expect(await loader(args())).toMatchObject({ data: { status: 'error' } });
    }
    failure = 0;

    for (const fields of [
      { intent: 'set-primary', port: '70000' },
      { intent: 'set-primary', port: '3000x' },
      { intent: 'bogus', port: '3000' },
      { intent: 'set-visibility', port: '3000', visibility: 'bad' },
    ]) {
      expect(await change(fields)).toMatchObject({ init: { status: 400 }, data: { code: 'INVALID_PORT_ACTION' } });
    }
    expect(writes).toBe(0);

    const valid = stored;
    stored = '{';
    expect(await change()).toMatchObject({ init: { status: 502 }, data: { code: 'INVALID_PORT_STATE' } });
    expect(writes).toBe(0);
    stored = valid;
    expect(await change()).toMatchObject({ data: { ok: true } });
    expect(writes).toBe(1);
    expect(await loader(args())).toMatchObject({
      data: { data: { portsState: { primaryPort: 5173, visibility: { 3000: 'private' } } } },
    });
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
