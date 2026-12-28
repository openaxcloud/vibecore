import { createServer } from 'node:http';
import { afterEach, expect, it, vi } from 'vitest';
import { buildAiGatewayApp } from './app.js';

const frame = (value: unknown) => 'data: ' + JSON.stringify(value) + '\n\n';
const report = '{"summary":"Ready","verification":["tests passed"]}';
const delta = frame({ choices: [{ delta: { content: report } }] });
const failure = frame({ error: { code: 400, message: 'private-provider-detail' } });
const done = 'data: [DONE]\n\n';

afterEach(() => {
  vi.unstubAllEnvs();
});

// Exercise the actual Fastify route, routing, HTTP reader and lane aggregation.
async function run(primary: string, backup = delta + done) {
  vi.stubEnv('DATABASE_URL', undefined);

  const calls: string[] = [];

  const server = createServer((req, res) => {
    req.resume();

    const provider = req.url?.split('/')[1] ?? '';
    calls.push(provider);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(provider === 'primary' ? primary : backup);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  const address = server.address();

  if (!address || typeof address === 'string') {
    throw Error('No local provider');
  }

  const base = 'http://127.0.0.1:' + address.port;
  vi.stubEnv('OPENAI_BASE_URL', base + '/primary');
  vi.stubEnv('OPENAI_API_KEY', 'fixture');
  vi.stubEnv('GROQ_BASE_URL', base + '/backup');
  vi.stubEnv('GROQ_API_KEY', 'fixture');
  vi.stubEnv('AI_FALLBACK_PROVIDERS', 'groq');

  const recordRun = vi.fn(async () => undefined);
  const app = await buildAiGatewayApp({ logger: false, env: { NODE_ENV: 'test' }, agentRunPersistence: { recordRun } });

  try {
    const response = await app.inject({
      method: 'POST',
      url: '/v1/agent-runs/stream',
      payload: {
        mode: 'parallel-subagents',
        organizationId: 'org_test',
        provider: 'openai',
        model: 'gpt-4.1',
        plan: 'pro',
        roles: [{ id: 'architect', title: 'Architect', responsibility: 'Plan architecture', output: 'JSON' }],
        messages: [{ role: 'user', content: 'Design a dashboard' }],
      },
    });
    expect(response.statusCode).toBe(200);
    expect(response.payload).not.toContain('private-provider-detail');

    const events = response.payload
      .trim()
      .split('\n\n')
      .map((line) => JSON.parse(line.slice(6)));

    const terminal = events.at(-1);
    expect(terminal.type).toBe('run-done');
    expect(recordRun).toHaveBeenCalledTimes(1);
    expect(recordRun).toHaveBeenCalledWith(
      expect.objectContaining({
        response: expect.objectContaining({ status: terminal.status, results: terminal.results }),
      }),
    );
    expect(events.filter((event) => event.type === 'lane-done').map((event) => event.result)).toEqual(terminal.results);

    return {
      calls,
      status: terminal.status,
      result: terminal.results[0],
      text: events
        .filter((event) => event.type === 'lane-delta')
        .map((event) => event.content)
        .join(''),
    };
  } finally {
    await app.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

it.each([
  ['permanent rejection', failure + done],
  ['transient rejection', frame({ error: { code: 503 } }) + done],
  ['content filter', frame({ choices: [{ finish_reason: 'content_filter' }] }) + done],
  ['token cap in a message delta', frame({ delta: { stop_reason: 'max_tokens' } })],
  ['token cap in a candidate', frame({ candidates: [{ finishReason: 'MAX_TOKENS' }] })],
  ['local model token cap', frame({ done: true, done_reason: 'length' })],
  ['unterminated final error line', failure.trim()],
  ['provider token limit', frame({ choices: [{ delta: {}, finish_reason: 'length' }] }) + done],
  ['in-band error finish', frame({ choices: [{ delta: {}, finish_reason: 'error' }] }) + done],
  ['SSE error event', 'event: error\ndata: {"message":"private-provider-detail"}\n\n'],
])('never completes or replays a useful lane after %s', async (_name, suffix) => {
  expect(await run(delta + suffix)).toMatchObject({
    calls: ['primary'],
    status: 'partial',
    result: { status: 'partial', outputState: 'interrupted', verificationState: 'not_observed' },
    text: report,
  });
});
it('rejects a permanent failure before output without replay', async () => {
  expect(await run(failure + done)).toMatchObject({ calls: ['primary'], status: 'failed', text: '' });
});
it('recovers once from an explicit transient failure before output', async () => {
  expect(await run(frame({ error: { code: 503 } }) + done)).toMatchObject({
    calls: ['primary', 'backup'],
    status: 'complete',
    text: report,
  });
});
it('stops at the first completion marker', async () => {
  expect(await run(delta + done + delta)).toMatchObject({ calls: ['primary'], status: 'complete', text: report });
});
it('accepts a normal stop and trailing usage', async () => {
  expect(
    await run(delta + frame({ choices: [{ finish_reason: 'stop' }] }) + frame({ usage: {} }) + done),
  ).toMatchObject({ calls: ['primary'], status: 'complete', text: report });
});

it('retains text sharing the last frame with a truncation reason', async () => {
  const last = frame({ choices: [{ delta: { content: report }, finish_reason: 'length' }] });
  expect(await run(last)).toMatchObject({ calls: ['primary'], status: 'partial', text: report });
});
it('does not start another generation for an unclassified rejection', async () => {
  expect(await run(frame({ error: 'private-provider-detail' }))).toMatchObject({
    calls: ['primary'],
    status: 'failed',
    text: '',
  });
});
it('stops after both providers refuse before output', async () => {
  const busy = frame({ error: { code: 503 } });
  expect(await run(busy, busy)).toMatchObject({ calls: ['primary', 'backup'], status: 'failed', text: '' });
});
