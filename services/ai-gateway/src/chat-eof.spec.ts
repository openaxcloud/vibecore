import { once } from 'node:events';
import { createServer } from 'node:http';
import { afterEach, expect, it, vi } from 'vitest';
import { buildAiGatewayApp } from './app.js';

afterEach(() => {
  vi.unstubAllEnvs();
});

// Both hops use sockets. Abort only after the client has read a real provider delta.
it.each([
  ['openai', '', 'error'],
  ['openai', 'data: [DONE]', 'done'],
  ['openai', null, 'abort'],
  ['ollama', '', 'error'],
  ['ollama', '{"done":true,"done_reason":"stop"}', 'done'],
  ['ollama', '{"done":true}', 'done'],
  ['ollama', '{"done":true,"done_reason":"length"}', 'error'],
] as const)(
  '%s ending %j yields %s',
  async (provider, ending, expected) => {
    const local = provider === 'ollama';
    const calls: string[] = [];

    let upstreamClosed: Promise<unknown> | undefined;

    const upstream = createServer((req, res) => {
      calls.push(req.url ?? '');
      req.resume();
      res.writeHead(200, { 'content-type': local ? 'application/x-ndjson' : 'text/event-stream' });
      res.write(
        local
          ? '{"message":{"content":"first"},"done":false}\n'
          : 'data: {"choices":[{"delta":{"content":"first"}}]}\n\n',
      );

      if (ending === null) {
        upstreamClosed = once(res, 'close', { signal: AbortSignal.timeout(4000) });
      } else {
        res.end(ending);
      }
    });
    upstream.listen(0, '127.0.0.1');
    await once(upstream, 'listening');

    const address = upstream.address();

    if (!address || typeof address === 'string') {
      throw Error('No loopback provider');
    }

    const base = 'http://127.0.0.1:' + address.port;
    vi.stubEnv('DATABASE_URL', undefined);
    vi.stubEnv('OLLAMA_BASE_URL', base);
    vi.stubEnv('OPENAI_BASE_URL', base);
    vi.stubEnv('OPENAI_API_KEY', 'fixture');
    vi.stubEnv('AI_FALLBACK_PROVIDERS', '');

    const app = await buildAiGatewayApp({ logger: false, env: {}, agentRunPersistence: null });

    try {
      const url = await app.listen({ host: '127.0.0.1', port: 0 });
      const stop = new AbortController();

      const response = await fetch(url + '/chat/completions', {
        method: 'POST',
        signal: stop.signal,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          provider,
          model: local ? 'llama3.1' : 'gpt-4.1-mini',
          plan: 'enterprise',
          stream: true,
          messages: [{ role: 'user', content: 'fixture' }],
        }),
      });
      expect(response.status).toBe(200);

      if (expected === 'abort') {
        const reader = response.body!.getReader();
        expect(new TextDecoder().decode((await reader.read()).value)).toContain('"content":"first"');
        expect(upstreamClosed).toBeDefined();
        stop.abort();
        await expect(reader.read()).rejects.toMatchObject({ name: 'AbortError' });
        await upstreamClosed;
      } else {
        const events = (await response.text())
          .trim()
          .split('\n\n')
          .map((line) => JSON.parse(line.slice(6)));
        expect(events.map((event) => event.type)).toEqual(['delta', expected]);
        expect(events[0].content).toBe('first');
      }

      expect(calls).toEqual([local ? '/api/chat' : '/chat/completions']);
    } finally {
      upstream.closeAllConnections();
      upstream.close();
      await app.close();
    }
  },
  10000,
);
