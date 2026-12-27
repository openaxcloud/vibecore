import { BUILTIN_AGENT_ROUTING_CARD } from '@vibecore/billing/src/agent-routing';
import { buildExplicitRunPermit } from '@vibecore/billing/src/explicit-run';
import { formatDataStreamPart } from 'ai';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { action } from './api.chat';
import { retrieveMemoryForAgentContext, persistAgentMemoryCandidate } from '~/lib/.server/llm/agent-memory';
import { createAgentPlan } from '~/lib/.server/llm/create-agent-plan';
import { createSummary } from '~/lib/.server/llm/create-summary';
import { selectContext } from '~/lib/.server/llm/select-context';
import { loadUserMcpConfig } from '~/lib/.server/mcp/load-config.server';
import { prepareWebReferenceForChat } from '~/lib/.server/web/chat-web-reference';

const boundary = vi.hoisted(() => ({
  streamText: vi.fn(),
  streamStartup: vi.fn(),
  quota: vi.fn(),
  close: vi.fn(),
  usage: vi.fn(),
  api: vi.fn(),
  fetch: vi.fn(),
  toolReplay: vi.fn(),
  logInfo: vi.fn(),
  logWarn: vi.fn(),
}));
vi.mock('ai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('ai')>();

  return {
    ...actual,
    createDataStream: (...args: Parameters<typeof actual.createDataStream>) => {
      boundary.streamStartup();
      return actual.createDataStream(...args);
    },
  };
});
vi.mock('~/utils/logger', async (importOriginal) => {
  const actual = await importOriginal<typeof import('~/utils/logger')>();

  return {
    ...actual,
    createScopedLogger: (scope: string) => ({
      ...actual.createScopedLogger(scope),
      info: boundary.logInfo,
      warn: boundary.logWarn,
    }),
  };
});
vi.mock('~/lib/.server/llm/stream-text', () => ({ streamText: boundary.streamText }));
vi.mock('~/lib/.server/ai-usage', () => ({
  checkChatQuota: boundary.quota,
  recordChatUsage: boundary.usage,
  recordProviderMetric: vi.fn(),
}));
vi.mock('~/lib/enterprise-api.server', () => ({ apiRequest: boundary.api }));
vi.mock('~/lib/.server/llm/agent-mode', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/lib/.server/llm/agent-mode')>()),
  isAgentModeRoutingDisabled: () => true,
}));
vi.mock('~/lib/.server/llm/agent-orchestration', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/lib/.server/llm/agent-orchestration')>()),
  shouldUseAgentOrchestration: () => false,
  buildAgentOrchestrationPlan: () => ({
    enabled: false,
    mode: 'single-model-lanes',
    reason: 'synthetic-test',
    roles: [],
  }),
}));
vi.mock('~/lib/.server/llm/agent-memory', () => ({
  retrieveMemoryForAgentContext: vi.fn(async () => null),
  persistAgentMemoryCandidate: vi.fn(async () => undefined),
  agentMemoryAnnotation: vi.fn(),
}));
vi.mock('~/lib/.server/llm/project-skills', () => ({ retrieveSkillsForAgentContext: vi.fn(async () => null) }));
vi.mock('~/lib/.server/web/rate-limit-redis.server', () => ({
  getWebReferenceRateLimitRedis: vi.fn(async () => null),
}));
vi.mock('~/lib/.server/web/chat-web-reference', () => ({
  prepareWebReferenceForChat: vi.fn(async ({ messages }) => ({ messagesForAgents: messages })),
}));
vi.mock('~/lib/.server/web/web-fetch-tool', () => ({ webFetchToolSet: () => ({}) }));
vi.mock('~/lib/.server/mcp/load-config.server', () => ({
  loadUserMcpConfig: vi.fn(async () => ({ mcpConfig: { mcpServers: {} }, maxLLMSteps: 1 })),
}));
vi.mock('~/lib/services/mcpService', () => ({
  filterEnabledMcpServers: (config: unknown) => config,
  MCPService: class {
    configuredServerCount = 0;
    toolsWithoutExecute = {};
    close = boundary.close;
    processToolInvocations = boundary.toolReplay;
  },
}));

vi.mock('~/lib/.server/llm/create-agent-plan', () => ({ createAgentPlan: vi.fn() }));
vi.mock('~/lib/.server/llm/create-summary', () => ({ createSummary: vi.fn() }));
vi.mock('~/lib/.server/llm/select-context', () => ({ getFilePaths: () => ['src/App.tsx'], selectContext: vi.fn() }));

const permit = () =>
  buildExplicitRunPermit({
    runId: 'fixture-message',
    projectId: 'synthetic-project',
    planKey: 'enterprise',
    card: BUILTIN_AGENT_ROUTING_CARD,
  });
const generated =
  '<boltArtifact id="fixture" title="Fixture"><boltAction type="file" filePath="src/App.tsx">export default () => null;</boltAction></boltArtifact>';

beforeEach(() => {
  vi.clearAllMocks();
  boundary.streamStartup.mockReset();
  boundary.quota.mockResolvedValue({ ok: true });
  boundary.close.mockResolvedValue(undefined);
  boundary.toolReplay.mockImplementation(async (messages) => messages);
  boundary.usage.mockResolvedValue(undefined);
  boundary.api.mockImplementation(async (_request, path) =>
    path.endsWith('/agent/explicit-run') ? permit() : { connections: [] },
  );
  boundary.fetch.mockImplementation(() => {
    throw new Error('No external network in contract fixtures');
  });
  vi.stubGlobal('fetch', boundary.fetch);
  boundary.streamText.mockImplementation(async (input) => ({
    mergeIntoDataStream(writer: { merge: (source: ReadableStream<string>) => void }) {
      writer.merge(
        new ReadableStream<string>({
          async start(controller) {
            controller.enqueue(formatDataStreamPart('text', generated));
            await input.options.onFinish({
              text: generated,
              finishReason: 'length',
              usage: { promptTokens: 10, completionTokens: 10, totalTokens: 20 },
            });
            controller.enqueue(
              formatDataStreamPart('finish_message', {
                finishReason: 'length',
                usage: { promptTokens: 10, completionTokens: 10 },
              }),
            );
            controller.close();
          },
        }),
      );
    },
  }));
});
afterEach(() => vi.unstubAllGlobals());

async function invoke(overrides: Record<string, unknown> = {}, language = 'fr') {
  const response = await action({
    request: new Request('http://synthetic.local/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'accept-language': language },
      body: JSON.stringify({
        messages: [{ id: 'fixture-message', role: 'user', content: 'Create a small app' }],
        files: { 'src/App.tsx': { type: 'file', content: 'old content' } },
        projectId: 'synthetic-project',
        chatMode: 'build',
        contextOptimization: true,
        maxLLMSteps: 50,
        agentPower: { buildTier: 'lite' },
        explicitModelChoice: { modele: 'gpt-5.6-luna' },
        explicitRunId: 'fixture-message',
        ...overrides,
      }),
    }),
    params: {},
    context: {},
  } as Parameters<typeof action>[0]);
  return { response, body: await response.text() };
}

test('explicit run reserves before generation, shares permit across bounded continuations and omits every paid auxiliary', async () => {
  const { response, body } = await invoke();
  expect(response.status).toBe(200);
  expect(body).toContain('src/App.tsx');
  expect(boundary.streamText).toHaveBeenCalledTimes(permit().maxCalls);

  const inputs = boundary.streamText.mock.calls.map(([input]) => input);
  expect(inputs.every((input) => input.explicitRun === inputs[0].explicitRun)).toBe(true);
  expect(inputs[0].forcedRoute).toEqual({ provider: 'OpenAI', model: 'gpt-5.6-luna' });
  expect(inputs[0].options.tools).toEqual({});
  expect(inputs[0].options.maxSteps).toBe(1);
  expect(inputs[0].agentOrchestrationPlan.enabled).toBe(false);
  expect(boundary.api.mock.invocationCallOrder[0]).toBeLessThan(boundary.streamText.mock.invocationCallOrder[0]);

  for (const dependency of [
    createAgentPlan,
    createSummary,
    selectContext,
    retrieveMemoryForAgentContext,
    persistAgentMemoryCandidate,
    loadUserMcpConfig,
    prepareWebReferenceForChat,
    boundary.toolReplay,
    boundary.fetch,
  ]) {
    expect(dependency).not.toHaveBeenCalled();
  }
});

test.each([
  { projectId: undefined },
  { explicitRunId: undefined },
  { planFirstEnabled: true },
  { planApproved: true },
  { agentPower: { buildTier: 'lite', extendedThinking: true } },
])('rejects incompatible request before provider or auxiliary calls: %j', async (overrides) => {
  const { response, body } = await invoke(overrides);
  expect(response.status).toBe(400);
  expect(JSON.parse(body)).toMatchObject({ code: 'EXPLICIT_RUN_REFUSED', isRetryable: false });
  expect(boundary.streamText).not.toHaveBeenCalled();
  expect(boundary.fetch).not.toHaveBeenCalled();
  expect(loadUserMcpConfig).not.toHaveBeenCalled();
});

test('API budget/auth refusal is fail closed and private', async () => {
  boundary.api.mockRejectedValue(new Response('private backend detail', { status: 403 }));

  const { response, body } = await invoke();
  expect(response.status).toBe(403);
  expect(body).not.toContain('private backend detail');
  expect(boundary.streamText).not.toHaveBeenCalled();
});

test.each([
  ['fr', 'La génération n’a pas démarré.'],
  ['en', 'Generation did not start.'],
])('a credit refusal stops ordinary chat in %s before generation and cannot be retried', async (language, visible) => {
  const { checkChatQuota } = await vi.importActual<typeof import('~/lib/.server/ai-usage')>('~/lib/.server/ai-usage');
  boundary.quota.mockImplementationOnce((input) => checkChatQuota({ ...input, bearerToken: 'fixture' }));
  boundary.fetch.mockResolvedValueOnce(Response.json({ code: 'CREDITS_RESERVATION_REFUSED' }, { status: 402 }));

  const { body } = await invoke({ explicitModelChoice: undefined, explicitRunId: undefined }, language);
  const frame = body.split('\n').find((line) => line.startsWith('3:'));
  expect(JSON.parse(JSON.parse(frame!.slice(2)))).toMatchObject({
    code: 'CREDITS_RESERVATION_REFUSED',
    message: expect.stringContaining(visible),
    statusCode: 402,
    isRetryable: false,
  });
  expect(boundary.streamText).not.toHaveBeenCalled();
});

test('ordinary chat bounds tool steps when the saved configuration is unavailable', async () => {
  vi.mocked(loadUserMcpConfig).mockRejectedValueOnce(new Error('synthetic configuration unavailable'));
  await invoke({
    explicitModelChoice: undefined,
    explicitRunId: undefined,
    maxLLMSteps: 51,
    contextOptimization: false,
  });
  expect(boundary.streamText.mock.calls[0][0].options.maxSteps).toBe(50);
});

test('Auto retains its existing helper path and carries no strict permit', async () => {
  // Stop after one output; ordinary continuation behaviour is covered separately.
  boundary.streamText.mockImplementation(async (input) => ({
    mergeIntoDataStream(writer: { merge: (source: ReadableStream<string>) => void }) {
      writer.merge(
        new ReadableStream<string>({
          async start(controller) {
            await input.options.onFinish({
              text: generated,
              finishReason: 'stop',
              usage: { promptTokens: 1, completionTokens: 1 },
            });
            controller.close();
          },
        }),
      );
    },
  }));

  const { response } = await invoke({ explicitModelChoice: undefined, contextOptimization: false });
  expect(response.status).toBe(200);
  expect(boundary.streamText.mock.calls[0][0].explicitRun).toBeUndefined();
  expect(loadUserMcpConfig).toHaveBeenCalledOnce();
  expect(retrieveMemoryForAgentContext).toHaveBeenCalledOnce();
  expect(prepareWebReferenceForChat).toHaveBeenCalledOnce();
});

for (const language of ['en', 'fr']) {
  for (const phase of ['startup', 'stream']) {
    test(`strict refusal stays private and non-retryable in ${phase}/${language}`, async () => {
      const failure = Object.assign(new Error('internal-budget-fixture'), {
        code: 'EXPLICIT_RUN_LIMIT',
        statusCode: 400,
      });

      if (phase === 'startup') {
        boundary.streamStartup.mockImplementation(() => {
          throw failure;
        });
      } else {
        boundary.streamText.mockRejectedValue(failure);
      }

      const { response, body } = await invoke({}, language);

      const payload =
        phase === 'startup'
          ? JSON.parse(body)
          : JSON.parse(
              JSON.parse(
                body
                  .split('\n')
                  .find((line) => line.startsWith('3:'))!
                  .slice(2),
              ),
            );
      expect(response.status).toBe(phase === 'startup' ? 400 : 200);
      expect(payload).toMatchObject({ code: 'EXPLICIT_RUN_LIMIT', statusCode: 400, isRetryable: false });
      expect(payload.message).toContain(language === 'fr' ? 'génération explicite' : 'explicit run');
      expect(body).not.toContain('internal-budget-fixture');
      expect(boundary.fetch).not.toHaveBeenCalled();
    });
  }
}

function terminalFixture(finishReason: 'stop' | 'length' | 'error' | 'unknown', text: string) {
  boundary.streamText.mockImplementation(async (input) => ({
    mergeIntoDataStream(writer: { merge: (source: ReadableStream<string>) => void }) {
      writer.merge(
        new ReadableStream<string>({
          async start(controller) {
            controller.enqueue(formatDataStreamPart('text', text));
            await input.options.onFinish({
              text,
              finishReason,
              usage: { promptTokens: 10, completionTokens: 10, totalTokens: 20 },
            });
            controller.enqueue(
              formatDataStreamPart('finish_message', {
                finishReason,
                usage: { promptTokens: 10, completionTokens: 10 },
              }),
            );
            controller.close();
          },
        }),
      );
    },
  }));
}

function terminalAnnotations(body: string) {
  return body
    .split('\n')
    .filter((line) => line.startsWith('8:'))
    .flatMap((line) => JSON.parse(line.slice(2)))
    .filter((value) => value.type === 'streamTerminal');
}

test.each(['error', 'unknown'] as const)(
  'terminal %s with zero files does not retry or claim generated completion',
  async (reason) => {
    terminalFixture(reason, 'Synthetic interrupted text');

    const { body } = await invoke();
    expect(boundary.streamText).toHaveBeenCalledTimes(1);
    expect(terminalAnnotations(body)).toMatchObject([
      { status: reason === 'error' ? 'error' : 'incomplete', finishReason: reason },
    ]);
    expect(terminalAnnotations(body)).toHaveLength(1);
  },
);

test('stop with an open file action is incomplete without a new paid call', async () => {
  terminalFixture(
    'stop',
    generated + '<boltArtifact id="second"><boltAction type="file" filePath="src/styles.css">body {',
  );

  const { body } = await invoke();
  expect(boundary.streamText).toHaveBeenCalledTimes(1);
  expect(terminalAnnotations(body)).toMatchObject([
    { status: 'incomplete', reason: 'open-action', openActions: 1, openArtifacts: 1 },
  ]);
});

test('two length segments stay bounded and report an output limit instead of completion', async () => {
  terminalFixture('length', generated);

  const { body } = await invoke();
  expect(boundary.streamText).toHaveBeenCalledTimes(2);
  expect(terminalAnnotations(body)).toMatchObject([
    { status: 'incomplete', finishReason: 'length', reason: 'output-limit', segments: 2 },
  ]);
  expect(terminalAnnotations(body)).toHaveLength(1);
});

test('closed stop reports one stream completion, without claiming an application verification', async () => {
  terminalFixture('stop', generated);

  const { body } = await invoke();
  expect(boundary.streamText).toHaveBeenCalledTimes(1);
  expect(terminalAnnotations(body)).toMatchObject([
    { status: 'complete', finishReason: 'stop', reason: 'finished', openActions: 0, openArtifacts: 0 },
  ]);
});

test('a failed continuation emits an error receipt without a third call or success outcome', async () => {
  terminalFixture('length', generated);

  const initial = boundary.streamText.getMockImplementation()!;
  boundary.streamText
    .mockImplementationOnce(initial)
    .mockRejectedValueOnce(new Error('synthetic continuation failure'));

  const { body } = await invoke();
  expect(boundary.streamText).toHaveBeenCalledTimes(2);
  expect(terminalAnnotations(body)).toMatchObject([{ status: 'error', reason: 'continuation-error' }]);

  const progress = body
    .split('\n')
    .filter((line) => line.startsWith('2:'))
    .flatMap((line) => JSON.parse(line.slice(2)));
  expect(progress.filter((entry) => entry.outcome)).toMatchObject([{ outcome: 'error' }]);
});

function diagnosticEvent(event: string) {
  return boundary.logInfo.mock.calls
    .map(([value]) => {
      try {
        return JSON.parse(value);
      } catch {
        return undefined;
      }
    })
    .find((value) => value?.event === event);
}

test('stream closure correlates with the terminal receipt without logging generated content', async () => {
  terminalFixture('stop', generated);

  const { body } = await invoke();
  const [terminal] = terminalAnnotations(body);
  const closed = diagnosticEvent('chat.stream.closed');
  expect(closed).toMatchObject({
    projectId: 'synthetic-project',
    messageId: terminal.messageId,
    terminalObserved: true,
    finishReason: 'stop',
  });
  expect(JSON.stringify(closed)).not.toContain('src/App.tsx');
});

// These counters describe emitted protocol, not validated or applied workspace writes.
const splitFileMarker = generated.indexOf('type="file"') + 7;

test.each([
  {
    name: 'a file marker split across segments',
    first: generated.slice(0, splitFileMarker),
    second: generated.slice(splitFileMarker),
    finishReason: 'stop',
    status: 'complete',
    fileActions: 1,
    openActions: 0,
    openArtifacts: 0,
  },
  {
    name: 'distinct file actions in both segments',
    first: generated,
    second: generated.replaceAll('fixture', 'second').replace('src/App.tsx', 'src/Other.tsx'),
    finishReason: 'stop',
    status: 'complete',
    fileActions: 2,
    openActions: 0,
    openArtifacts: 0,
  },
  {
    name: 'a file marker still incomplete at stop',
    first: generated.slice(0, splitFileMarker - 2),
    second: generated.slice(splitFileMarker - 2, splitFileMarker),
    finishReason: 'stop',
    status: 'incomplete',
    fileActions: 0,
    openActions: 1,
    openArtifacts: 1,
  },
  {
    name: 'a closed split file at the output limit',
    first: generated.slice(0, splitFileMarker),
    second: generated.slice(splitFileMarker),
    finishReason: 'length',
    status: 'incomplete',
    fileActions: 1,
    openActions: 0,
    openArtifacts: 0,
  },
  {
    name: 'a closed split file followed by provider error',
    first: generated.slice(0, splitFileMarker),
    second: generated.slice(splitFileMarker),
    finishReason: 'error',
    status: 'error',
    fileActions: 1,
    openActions: 0,
    openArtifacts: 0,
  },
] as const)('continuation preserves emitted-file evidence: $name', async (fixture) => {
  let calls = 0;
  boundary.streamText.mockImplementation(async (input) => {
    const index = calls++;
    const text = index === 0 ? fixture.first : fixture.second;
    const finishReason = index === 0 ? 'length' : fixture.finishReason;

    return {
      mergeIntoDataStream(writer: { merge: (source: ReadableStream<string>) => void }) {
        writer.merge(
          new ReadableStream<string>({
            async start(controller) {
              controller.enqueue(formatDataStreamPart('text', text));
              await input.options.onFinish({
                text,
                finishReason,
                usage: { promptTokens: 10, completionTokens: 10, totalTokens: 20 },
              });
              controller.enqueue(
                formatDataStreamPart('finish_message', {
                  finishReason,
                  usage: { promptTokens: 10, completionTokens: 10 },
                }),
              );
              controller.close();
            },
          }),
        );
      },
    };
  });

  const { body } = await invoke();
  expect(boundary.streamText).toHaveBeenCalledTimes(2);
  expect(terminalAnnotations(body)).toHaveLength(1);
  expect(terminalAnnotations(body)).toMatchObject([
    {
      status: fixture.status,
      finishReason: fixture.finishReason,
      fileActions: fixture.fileActions,
      openActions: fixture.openActions,
      openArtifacts: fixture.openArtifacts,
      segments: 2,
    },
  ]);
  expect(boundary.fetch).not.toHaveBeenCalled();
});

test('only the bounded final outcome persists a content-bound receipt across two segments', async () => {
  terminalFixture('length', generated);

  const original = boundary.streamText.getMockImplementation()!;

  const persisted = () =>
    boundary.api.mock.calls
      .filter(([, path]) => String(path).endsWith('/transcript'))
      .flatMap(([, , options]) => JSON.parse(options.body).messages)
      .filter((message: { role: string }) => message.role === 'assistant');

  let calls = 0;
  boundary.streamText.mockImplementation(async (...args) => {
    if (++calls === 2) {
      expect(persisted().every((message: { terminalReceipt?: unknown }) => !message.terminalReceipt)).toBe(true);
    }

    return original(...args);
  });

  const { body } = await invoke({ conversationId: 'synthetic-conversation', clientMessageId: 'fixture-message' });
  const writes = persisted();
  expect(calls).toBe(2);
  expect(writes.length).toBeGreaterThanOrEqual(2);
  expect(writes[0].terminalReceipt).toBeUndefined();
  expect(writes.at(-1).terminalReceipt).toEqual(terminalAnnotations(body)[0]);
  expect(writes.at(-1).terminalReceipt).toMatchObject({
    status: 'incomplete',
    segments: 2,
    contentSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
  });
  expect(writes.at(-1).content).toBe(generated + generated);
});

test('a final receipt absent from the stored winner is logged as unconfirmed, not persisted', async () => {
  terminalFixture('stop', generated);

  const previous = boundary.api.getMockImplementation()!;
  boundary.api.mockImplementation(async (...args) => {
    const [, path, options] = args;

    if (String(path).endsWith('/transcript')) {
      const message = JSON.parse(options.body).messages[0];

      if (message.terminalReceipt) {
        return { messages: [{ ...message, content: generated + ' concurrent extension', terminalReceipt: undefined }] };
      }
    }

    return previous(...args);
  });
  await invoke({ conversationId: 'synthetic-conversation', clientMessageId: 'fixture-message' });

  const events = boundary.logInfo.mock.calls.map(([text]) => {
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  });
  expect(events).toContainEqual(
    expect.objectContaining({ event: 'chat.reponse.terminale.non-confirmee', projectId: 'synthetic-project' }),
  );
  expect(events.filter((event) => event?.terminalReceiptConfirmed !== undefined)).toEqual([
    expect.objectContaining({ event: 'chat.reponse.terminale.non-confirmee', terminalReceiptConfirmed: false }),
  ]);
});

test('an unresolved terminal 409 is logged without an HTTP retry or a persistence success', async () => {
  terminalFixture('stop', generated);

  const previous = boundary.api.getMockImplementation()!;

  let finalWrites = 0;
  boundary.api.mockImplementation(async (...args) => {
    const [, path, options] = args;

    if (String(path).endsWith('/transcript') && JSON.parse(options.body).messages[0].terminalReceipt) {
      finalWrites++;
      throw Object.assign(new Error('TRANSCRIPT_CONFLICT'), { statusCode: 409, code: 'TRANSCRIPT_CONFLICT' });
    }

    return previous(...args);
  });
  await invoke({ conversationId: 'synthetic-conversation', clientMessageId: 'fixture-message' });
  expect(finalWrites).toBe(1);
  expect(boundary.logWarn.mock.calls).toContainEqual([expect.stringContaining('TRANSCRIPT_CONFLICT')]);

  const finalSuccesses = boundary.logInfo.mock.calls.filter(([text]) =>
    String(text).includes('"terminalReceiptConfirmed":true'),
  );
  expect(finalSuccesses).toEqual([]);
});

test.each([
  '<boltAction type="file" filePath="src/Home.tsx">orphan</boltAction>',
  '<boltArtifact id="p" title="Project"><boltAction type="file">no destination</boltAction></boltArtifact>',
])('a closed but unusable file instruction cannot confirm a build turn', async (text) => {
  terminalFixture('stop', text);

  const { body } = await invoke({ conversationId: 'synthetic-conversation' });
  expect(terminalAnnotations(body)).toMatchObject([{ status: 'incomplete', reason: 'no-files', fileActions: 0 }]);
  expect(boundary.streamText).toHaveBeenCalledTimes(1);
});
