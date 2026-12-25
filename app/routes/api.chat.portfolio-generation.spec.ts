import { formatDataStreamPart } from 'ai';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { action } from './api.chat';
import { consignePremierProjet } from '~/lib/common/prompts/premier-projet';

const boundary = vi.hoisted(() => ({
  streamText: vi.fn(),
  streamStartup: vi.fn(),
  quota: vi.fn(),
  close: vi.fn(),
  usage: vi.fn(),
  metric: vi.fn(),
  api: vi.fn(),
  fetch: vi.fn(),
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
vi.mock('~/lib/.server/llm/stream-text', () => ({ streamText: boundary.streamText }));
vi.mock('~/lib/.server/ai-usage', () => ({
  checkChatQuota: boundary.quota,
  recordChatUsage: boundary.usage,
  recordProviderMetric: boundary.metric,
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
    async processToolInvocations(messages: unknown) {
      return messages;
    }
  },
}));

const frenchPrompt =
  'Créez un portfolio soigné avec études de cas, articles de blog et formulaires de contact dédié à l’ia';
const englishPrompt =
  'Create an AI portfolio with searchable case studies, editable blog articles and working contact forms';
const generatedFixture =
  '<boltArtifact id="synthetic-model-output" title="Synthetic model boundary"><boltAction type="file" filePath="src/RequestedPortfolio.tsx">export const source = "synthetic model fixture";</boltAction></boltArtifact>';

beforeEach(() => {
  vi.clearAllMocks();
  boundary.streamStartup.mockReset();
  boundary.quota.mockResolvedValue({ ok: true });
  boundary.close.mockResolvedValue(undefined);
  boundary.usage.mockResolvedValue(undefined);
  boundary.metric.mockResolvedValue(undefined);
  boundary.api.mockResolvedValue({ connections: [] });
  boundary.fetch.mockImplementation(() => {
    throw new Error('External network forbidden in this route test');
  });
  vi.stubGlobal('fetch', boundary.fetch);
  boundary.streamText.mockImplementation(async (input) => ({
    mergeIntoDataStream(writer: { merge: (source: ReadableStream<string>) => void }) {
      writer.merge(
        new ReadableStream<string>({
          async start(controller) {
            controller.enqueue(formatDataStreamPart('text', generatedFixture));
            await input.options.onFinish({
              text: generatedFixture,
              finishReason: 'stop',
              usage: { promptTokens: 10, completionTokens: 10, totalTokens: 20 },
            });
            controller.enqueue(
              formatDataStreamPart('finish_message', {
                finishReason: 'stop',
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

async function invoke(prompt: string, files: Record<string, unknown> = {}) {
  const messages = [{ id: 'synthetic-user-message', role: 'user', content: prompt }];

  const response = await action({
    request: new Request('http://synthetic.local/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'accept-language': 'fr' },
      body: JSON.stringify({
        messages,
        files,
        projectId: 'synthetic-project',
        chatMode: 'build',
        contextOptimization: false,
        maxLLMSteps: 1,
        agentPower: { buildTier: 'lite' },
      }),
    }),
    params: {},
    context: {},
  } as Parameters<typeof action>[0]);
  expect(response.status).toBe(200);

  const stream = await response.text();
  expect(boundary.fetch).not.toHaveBeenCalled();

  return { stream, messages };
}

const wrappedFrenchPrompt = consignePremierProjet(frenchPrompt, {
  label: 'Website',
  framework: 'React + Vite + TypeScript',
  generationHint:
    'Build this as a React/Vite web application with TypeScript, sized to the idea, with a live preview that starts with npm run dev.',
});

for (const [language, prompt] of [
  ['FR', frenchPrompt],
  ['EN', englishPrompt],
  ['FR wrapped', wrappedFrenchPrompt],
]) {
  test(`${language}: fresh portfolio intent reaches generation intact instead of a static unrelated site`, async () => {
    const { stream, messages } = await invoke(prompt);

    /*
     * On the old route these discriminating assertions expose the actual bad
     * response, rather than merely checking whether a helper is mentioned.
     */
    expect(stream, `model calls=${boundary.streamText.mock.calls.length}`).not.toContain(
      'Have a product worth sharpening?',
    );
    expect(boundary.streamText).toHaveBeenCalledTimes(1);
    expect(boundary.streamText.mock.calls[0][0]).toMatchObject({ messages, files: {}, chatMode: 'build' });
    expect(stream).toContain('synthetic-model-output');
    expect(stream).not.toContain('cached-portfolio-site');
    expect(boundary.quota).toHaveBeenCalledTimes(1);
    expect(boundary.close).toHaveBeenCalled();
  });
}

test('existing workspace and user request reach generation without rewriting files to a starter template', async () => {
  const files = Object.fromEntries(
    ['App.tsx', 'billing.ts', 'api.ts', 'Chart.tsx', 'Header.tsx', 'Table.tsx', 'settings.tsx', 'dashboard.tsx'].map(
      (name) => [`/home/project/src/${name}`, { type: 'file', content: `// existing ${name}` }],
    ),
  );

  const original = JSON.stringify(files);
  const { stream, messages } = await invoke(frenchPrompt, files);
  expect(boundary.streamText).toHaveBeenCalledTimes(1);
  expect(boundary.streamText.mock.calls[0][0]).toMatchObject({ messages, files });
  expect(JSON.stringify(files)).toBe(original);
  expect(stream).toContain('synthetic-model-output');
  expect(stream).not.toContain('cached-portfolio-site');
});

test('quota refusal still blocks both generation and any portfolio artifact', async () => {
  boundary.quota.mockResolvedValue({
    ok: false,
    statusCode: 429,
    code: 'QUOTA_EXCEEDED',
    message: 'Synthetic quota refusal',
  });

  const { stream } = await invoke(frenchPrompt);
  expect(boundary.quota).toHaveBeenCalledTimes(1);
  expect(boundary.streamText).not.toHaveBeenCalled();
  expect(stream).toContain('QUOTA_EXCEEDED');
  expect(stream).not.toContain('cached-portfolio-site');
  expect(stream).not.toContain('synthetic-model-output');
  expect(boundary.close).toHaveBeenCalled();
});

test('model selection alone does not publish a model output receipt', async () => {
  const original = boundary.streamText.getMockImplementation()!;
  boundary.streamText.mockImplementationOnce(async (input) => {
    input.onModelDecision?.('synthetic-model', 'Synthetic');
    return original(input);
  });

  const { stream } = await invoke(frenchPrompt);
  expect(stream).not.toContain('"type":"modelOutput"');
});

test('a model text receipt is forwarded without turning it into a completion claim', async () => {
  const original = boundary.streamText.getMockImplementation()!;
  boundary.streamText.mockImplementationOnce(async (input) => {
    input.onModelDecision?.('synthetic-selected', 'Synthetic');
    input.onModelOutput?.({ provider: 'SyntheticFallback', model: 'synthetic-output', evidence: 'text-delta' });

    return original(input);
  });

  const { stream } = await invoke(frenchPrompt);
  expect(stream).toContain('"type":"modelOutput"');
  expect(stream).toContain('"model":"synthetic-output"');
  expect(stream).toContain('"evidence":"text-delta"');
});

test('continuations publish their own model output receipt instead of retaining only the first selection', async () => {
  const original = boundary.streamText.getMockImplementation()!;

  let calls = 0;
  boundary.streamText.mockImplementation(async (input) => {
    const segment = ++calls;
    input.onModelOutput?.({ provider: 'Synthetic', model: `synthetic-segment-${segment}`, evidence: 'text-delta' });

    return original({
      ...input,
      options: {
        ...input.options,
        onFinish: (event: Record<string, unknown>) =>
          input.options.onFinish({ ...event, finishReason: segment === 1 ? 'length' : 'stop' }),
      },
    });
  });

  const { stream } = await invoke(frenchPrompt);
  expect(calls).toBe(2);
  expect(stream).toContain('"model":"synthetic-segment-1"');
  expect(stream).toContain('"model":"synthetic-segment-2"');
});

for (const language of ['en', 'fr']) {
  test(`HTTP startup credit error preserves safe non-retryable contract (${language})`, async () => {
    boundary.streamStartup.mockImplementationOnce(() => {
      throw Object.assign(new Error('API key private-test-marker: Your prepayment credits are depleted.'), {
        statusCode: 400,
        isRetryable: true,
      });
    });

    const response = await action({
      request: new Request('http://synthetic.local/api/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'accept-language': language },
        body: JSON.stringify({
          messages: [{ id: 'credit-contract', role: 'user', content: 'Hello' }],
          projectId: 'synthetic-project',
          contextOptimization: false,
          agentPower: { buildTier: 'lite' },
        }),
      }),
      params: {},
      context: {},
    } as Parameters<typeof action>[0]);
    expect(response.status).toBe(503);
    expect(response.headers.get('content-type')).toContain('application/json');

    const payload = await response.json();
    expect(payload).toMatchObject({
      error: true,
      code: 'PROVIDER_CREDITS_EXHAUSTED',
      statusCode: 503,
      isRetryable: false,
    });
    expect(payload.message).toContain(language === 'fr' ? 'administrateur de la plateforme' : 'platform administrator');
    expect(JSON.stringify(payload)).not.toContain('private-test-marker');
    expect(boundary.streamText).not.toHaveBeenCalled();
    expect(boundary.fetch).not.toHaveBeenCalled();
  });
}

test('admission closes between turns without releasing the admitted turn at HTTP response', async () => {
  const { promise: effect, resolve: settle } = Promise.withResolvers<void>();
  const { promise: verifying, resolve: started } = Promise.withResolvers<void>();

  let releaseSegment!: () => void;

  const segmentBarrier = new Promise<void>((resolve) => {
    releaseSegment = resolve;
  });
  boundary.streamText.mockImplementationOnce(async (input) => ({
    mergeIntoDataStream(writer: { merge(source: ReadableStream<string>): void }) {
      writer.merge(
        new ReadableStream<string>({
          async start(controller) {
            await segmentBarrier;
            await input.options.onFinish({
              text: 'partial',
              finishReason: 'length',
              usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
            });
            controller.close();
          },
        }),
      );
    },
  }));

  const metricEntered = Promise.withResolvers<void>();
  const metricFinished = Promise.withResolvers<void>();
  boundary.metric.mockImplementation(async () => {
    metricEntered.resolve();
    await metricFinished.promise;
  });

  let closed = false;
  let finished = false;
  let verificationStarted = false;

  const generationAdmission = {
    begin: async () =>
      closed
        ? { code: 'GENERATION_ADMISSION_CLOSED' }
        : {
            afterTerminal: async () => {
              verificationStarted = true;
              started();
              await effect;
              finished = true;
            },
          },
  };
  const call = () =>
    action({
      context: { generationAdmission },
      params: {},
      request: new Request('http://synthetic.local/api/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          messages: [{ id: 'local', role: 'user', content: englishPrompt }],
          files: {},
          projectId: 'synthetic-project',
          chatMode: 'build',
          contextOptimization: false,
          maxLLMSteps: 1,
          agentPower: { buildTier: 'lite' },
        }),
      }),
    } as unknown as Parameters<typeof action>[0]);

  const first = await call();
  expect(first.status).toBe(200);

  const drain = first.text();
  closed = true;

  try {
    const second = await call();
    expect(second.status).toBe(503);
    expect((await second.json()).code).toBe('GENERATION_ADMISSION_CLOSED');
    releaseSegment();
    await metricEntered.promise;
    expect(verificationStarted).toBe(false);
    expect(finished).toBe(false);
    metricFinished.resolve();
    await verifying;
    expect(finished).toBe(false);
    expect(boundary.streamText).toHaveBeenCalledTimes(2);
  } finally {
    releaseSegment();
    metricFinished.resolve();
    settle();
  }
  await drain;
  expect(finished).toBe(true);
});

test('server qualification refuses duplicate turns before opening the provider', async () => {
  vi.stubEnv('VC_QUALIFY_GENERATION_ADMISSION', '1');
  vi.stubEnv('INTERNAL_API_SHARED_SECRET', 'synthetic-admission');

  try {
    boundary.api.mockResolvedValue({ decision: 'existing' });

    const response = await action({
      request: new Request('http://localhost/api/chat', {
        method: 'POST',
        body: JSON.stringify({
          projectId: 'project',
          conversationId: 'conversation',
          clientMessageId: 'turn',
          messages: [{ id: 'turn', role: 'user', content: 'Synthetic request' }],
          files: {},
          chatMode: 'build',
        }),
      }),
      params: {},
      context: {},
    } as Parameters<typeof action>[0]);
    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe('GENERATION_ALREADY_OR_UNCONFIRMED');
    expect(boundary.api).toHaveBeenCalledTimes(1);
    expect(boundary.api.mock.calls[0][1]).toBe('/projects/project/ai/conversations/conversation/admission');
    expect(JSON.parse(boundary.api.mock.calls[0][2].body)).toEqual({
      clientMessageId: 'turn',
      replica: expect.any(String),
      fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(boundary.streamText).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllEnvs();
  }
});

test('a tool registration without a durable acknowledgement stops before the provider', async () => {
  vi.stubEnv('VC_QUALIFY_GENERATION_ADMISSION', '1');
  vi.stubEnv('INTERNAL_API_SHARED_SECRET', 'synthetic-admission');

  const effects: string[] = [];
  boundary.api.mockImplementation(async (_request, path, init) => {
    if (!path.endsWith('/admission')) {
      return { connections: [] };
    }

    const { effect } = JSON.parse(init.body);

    if (!effect) {
      return { decision: 'accepted' };
    }

    effects.push(effect.kind);

    return { decision: 'unknown' };
  });

  try {
    const response = await action({
      request: new Request('http://localhost/api/chat', {
        method: 'POST',
        body: JSON.stringify({
          projectId: 'project',
          conversationId: 'conversation',
          clientMessageId: 'turn',
          messages: [{ id: 'turn', role: 'user', content: englishPrompt }],
          files: {},
          chatMode: 'build',
          maxLLMSteps: 1,
          agentPower: { buildTier: 'lite' },
        }),
      }),
      params: {},
      context: {},
    } as Parameters<typeof action>[0]);
    await response.text();
    expect(effects).toContain('tool-dispatch');
    expect(boundary.streamText).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllEnvs();
  }
});

test.each(['unknown', 'recorded'])('a completed provider turn respects accounting admission %s', async (decision) => {
  vi.stubEnv('VC_QUALIFY_GENERATION_ADMISSION', '1');
  vi.stubEnv('INTERNAL_API_SHARED_SECRET', 'synthetic-admission');

  const effects: string[] = [];
  boundary.api.mockImplementation(async (_request, path, init) => {
    if (!path.endsWith('/admission')) {
      return { connections: [] };
    }

    const { effect } = JSON.parse(init.body);

    if (!effect) {
      return { decision: 'accepted' };
    }

    effects.push(effect.kind);

    return effect.kind === 'accounting' ? { decision } : { decision: 'recorded', dispatch: crypto.randomUUID() };
  });

  try {
    const response = await action({
      request: new Request('http://localhost/api/chat', {
        method: 'POST',
        body: JSON.stringify({
          projectId: 'project',
          conversationId: 'conversation',
          clientMessageId: 'turn',
          messages: [{ id: 'turn', role: 'user', content: englishPrompt }],
          files: {},
          chatMode: 'build',
          maxLLMSteps: 1,
          agentPower: { buildTier: 'lite' },
        }),
      }),
      params: {},
      context: {},
    } as Parameters<typeof action>[0]);
    await response.text();
    expect(boundary.streamText).toHaveBeenCalledTimes(1);
    expect(boundary.usage).toHaveBeenCalledTimes(decision === 'recorded' ? 1 : 0);
    expect(effects).toContain('accounting');
  } finally {
    vi.unstubAllEnvs();
  }
});
