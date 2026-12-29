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
async function run(
  primary: string,
  backup = delta + done,
  providerId: 'openai' | 'anthropic' | 'google-gemini' = 'openai',
) {
  vi.stubEnv('DATABASE_URL', undefined);

  const calls: string[] = [];
  const anthropic = providerId === 'anthropic';
  const requests: unknown[] = [];

  const server = createServer(async (req, res) => {
    let body = '';

    for await (const chunk of req) {
      body += chunk;
    }
    requests.push({
      method: req.method,
      url: req.url?.split('?')[0],
      version: req.headers['anthropic-version'],
      body: JSON.parse(body),
    });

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
  vi.stubEnv('GOOGLE_GEMINI_BASE_URL', base + '/primary');
  vi.stubEnv('GOOGLE_GEMINI_API_KEY', 'fixture');
  vi.stubEnv('ANTHROPIC_BASE_URL', base + '/primary');
  vi.stubEnv('ANTHROPIC_API_KEY', 'fixture');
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
        provider: providerId,
        model: { anthropic: 'claude-3-5-sonnet-latest', openai: 'gpt-4.1', 'google-gemini': 'gemini-2.5-pro' }[
          providerId
        ],
        plan: 'pro',
        roles: [{ id: 'architect', title: 'Architect', responsibility: 'Plan architecture', output: 'JSON' }],
        messages: [{ role: 'user', content: 'Design a dashboard' }],
      },
    });

    if (providerId === 'google-gemini') {
      expect(requests).toContainEqual(
        expect.objectContaining({ method: 'POST', url: '/primary/models/gemini-2.5-pro:streamGenerateContent' }),
      );
    }

    if (anthropic) {
      expect(requests[0]).toMatchObject({
        method: 'POST',
        url: '/primary/v1/messages',
        version: '2023-06-01',
        body: { stream: true, model: 'claude-3-5-sonnet-latest', messages: expect.any(Array) },
      });
    }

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

const event = (type: string, fields: Record<string, unknown> = {}) =>
  'event: ' + type + '\n' + frame({ type, ...fields });
const start = event('message_start', {
  message: {
    id: 'msg_test',
    role: 'assistant',
    type: 'message',
    content: [],
    stop_reason: null,
    usage: { input_tokens: 3, output_tokens: 0 },
  },
});
const textBlock =
  start +
  event('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }) +
  event('content_block_delta', { index: 0, delta: { type: 'text_delta', text: report } });

const blockEnd = event('content_block_stop', { index: 0 });

const reason = (stopReason: string) =>
  event('message_delta', { delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 12 } });

const stop = event('message_stop');
const error = event('error', { error: { type: 'overloaded_error', message: 'private-provider-detail' } });
const messages = (stream: string) => run(stream, undefined, 'anthropic');

it.each([
  ['event error after final text', error],
  ['error after end_turn', blockEnd + reason('end_turn') + error],
  ['EOF after text', ''],
  ['EOF after end_turn', blockEnd + reason('end_turn')],
  ['missing stop reason', blockEnd + stop],
  ['foreign terminal', blockEnd + reason('end_turn') + done],
  ...['max_tokens', 'model_context_window_exceeded', 'pause_turn', 'tool_use', 'refusal'].map((value) => [
    value,
    blockEnd + reason(value) + stop,
  ]),
])('Anthropic Messages cannot complete a report on %s', async (_name, suffix) => {
  expect(await messages(textBlock + suffix)).toMatchObject({
    calls: ['primary'],
    status: 'partial',
    result: { outputState: 'interrupted' },
    text: report,
  });
});
it.each(['end_turn', 'stop_sequence'])(
  'Anthropic Messages completes only once on %s and message_stop',
  async (value) => {
    expect(await messages(textBlock + blockEnd + reason(value) + stop)).toMatchObject({
      calls: ['primary'],
      status: 'complete',
      text: report,
    });
  },
);
it('ignores events after the Messages terminal', async () => {
  expect(await messages(textBlock + blockEnd + reason('end_turn') + stop + error)).toMatchObject({
    calls: ['primary'],
    status: 'complete',
    text: report,
  });
});
it('does not replay an empty interrupted Messages stream', async () => {
  expect(await messages(start)).toMatchObject({ calls: ['primary'], status: 'failed', text: '' });
});
it('does not replay empty OpenAI EOF on the backup', async () => {
  expect(await run('')).toMatchObject({ calls: ['primary'], status: 'failed', text: '' });
});
it('keeps the final delta but interrupts the lane without a sentinel', async () => {
  expect(await run(delta.trim())).toMatchObject({ calls: ['primary'], status: 'partial', text: report });
});

it('accepts Gemini candidate STOP followed by EOF without a separate sentinel', async () => {
  const candidate = frame({ candidates: [{ content: { parts: [{ text: report }] }, finishReason: 'STOP' }] });
  expect(await run(candidate, undefined, 'google-gemini')).toMatchObject({
    calls: ['primary'],
    status: 'complete',
    text: report,
  });
});

it('accepts an explicit compatible stop followed by usage and clean EOF', async () => {
  expect(await run(delta + frame({ choices: [{ finish_reason: 'stop' }] }) + frame({ usage: {} }))).toMatchObject({
    calls: ['primary'],
    status: 'complete',
    text: report,
  });
});

it('does not mask an error after a compatible stop reason', async () => {
  expect(await run(delta + frame({ choices: [{ finish_reason: 'stop' }] }) + failure)).toMatchObject({
    calls: ['primary'],
    status: 'partial',
    text: report,
  });
});

it('rejects Gemini EOF without STOP even after a useful candidate', async () => {
  const candidate = frame({ candidates: [{ content: { parts: [{ text: report }] } }] });
  expect(await run(candidate, undefined, 'google-gemini')).toMatchObject({
    calls: ['primary'],
    status: 'partial',
    text: report,
  });
});
