import { formatDataStreamPart } from 'ai';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { action } from './api.chat';
import { projectAiMessagesToChatMessages } from '~/components/chat/projectAiTranscript';
import { consignePremierProjet } from '~/lib/common/prompts/premier-projet';
import { StreamingMessageParser } from '~/lib/runtime/message-parser';

const boundary = vi.hoisted(() => ({
  streamText: vi.fn(),
  streamStartup: vi.fn(),
  quota: vi.fn(),
  close: vi.fn(),
  usage: vi.fn(),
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

let modelParts: string[];

beforeEach(() => {
  modelParts = [formatDataStreamPart('text', generatedFixture)];
  vi.clearAllMocks();
  boundary.streamStartup.mockReset();
  boundary.quota.mockResolvedValue({ ok: true });
  boundary.close.mockResolvedValue(undefined);
  boundary.usage.mockResolvedValue(undefined);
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
            for (const part of modelParts) {
              controller.enqueue(part);
            }
            await input.options.onFinish({
              text: modelParts
                .flatMap((chunk) => chunk.split('\n'))
                .filter((part) => part.startsWith('0:'))
                .map((part) => JSON.parse(part.slice(2)))
                .join(''),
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

async function invoke(prompt: string, files: Record<string, unknown> = {}, conversationId?: string, language = 'fr') {
  const messages = [{ id: 'synthetic-user-message', role: 'user', content: prompt }];

  const response = await action({
    request: new Request('http://synthetic.local/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'accept-language': language },
      body: JSON.stringify({
        messages,
        conversationId,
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
  modelParts = [...modelParts, formatDataStreamPart('reasoning', 'SYNTHETIC_PRIVATE')];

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

  const { stream } = await invoke(frenchPrompt, {}, 'synthetic-conversation');

  const rows = boundary.api.mock.calls
    .filter(([, path, options]) => path.endsWith('/transcript') && options?.method === 'PUT')
    .flatMap(([, , options]) => JSON.parse(options.body).messages);
  expect(
    rows.some(
      (row: { role: string; content: string }) =>
        row.role === 'assistant' && row.content.includes('RequestedPortfolio'),
    ),
  ).toBe(true);
  expect(JSON.stringify(rows)).not.toContain('SYNTHETIC_PRIVATE');
  expect(JSON.stringify(projectAiMessagesToChatMessages(rows))).not.toContain('SYNTHETIC_PRIVATE');
  expect(stream).not.toContain('SYNTHETIC_PRIVATE');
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

test.each([false, true])('preserves file text across SDK channels (interleaved=%s)', async (interleaved) => {
  const literal = '<div class="__boltThought__">placeholder</div>';
  const source = `export const example = '${literal}';\nexport default <Card description="before after" />;`;
  const middle = source.indexOf(' after');

  const parts = [
    formatDataStreamPart('tool_call', { toolCallId: 'public-tool', toolName: 'test', args: {} }),
    formatDataStreamPart('text', '<boltArtifact id="a" title="Fixture"><boltAct'),
    formatDataStreamPart('text', 'ion type="file" filePath="Home.tsx">' + source.slice(0, middle)),
    ...(interleaved
      ? [
          formatDataStreamPart('reasoning', 'SYNTHETIC_PRIVATE'),
          formatDataStreamPart('reasoning_signature', { signature: 'SYNTHETIC_PRIVATE' }),
        ]
      : []),
    formatDataStreamPart('text', source.slice(middle) + '</boltAction></boltArtifact>'),
    ...(interleaved ? [formatDataStreamPart('redacted_reasoning', { data: 'SYNTHETIC_PRIVATE' })] : []),
  ];
  modelParts = parts;

  const { stream } = await invoke('Create a synthetic example');
  const writes: string[] = [];

  const parser = new StreamingMessageParser({
    callbacks: {
      onActionStream: ({ action }) => expect(source.startsWith(action.content)).toBe(true),
      onActionClose: ({ action }) => writes.push(action.content),
    },
  });

  let content = '';

  for (const line of stream.split('\n')) {
    if (line.startsWith('0:')) {
      content += JSON.parse(line.slice(2));
      parser.parse('fixture', content);
    }
  }
  expect(writes).toEqual([source + '\n']);
  expect(stream).toContain('public-tool');
  expect(stream).not.toMatch(/^[gij]:/mu);
  expect(stream).not.toContain('SYNTHETIC_PRIVATE');
  expect(JSON.stringify(boundary.api.mock.calls)).not.toContain('SYNTHETIC_PRIVATE');
  expect(content).toBe(
    parts
      .filter((part) => part.startsWith('0:'))
      .map((part) => JSON.parse(part.slice(2)))
      .join(''),
  );
});

test.each([
  { batched: false, toolMs: 5, firstMs: 17, lastMs: 41 },
  { batched: false, toolMs: 0, firstMs: 0, lastMs: 41 },
  { batched: true, toolMs: 17, firstMs: 17, lastMs: 17 },
])('times first text after a tool (batched=$batched, first=$firstMs ms)', async (timing) => {
  const { batched, toolMs, firstMs, lastMs } = timing;
  const tool = formatDataStreamPart('tool_call', { toolCallId: 'public-tool', toolName: 'test', args: {} });
  const first = formatDataStreamPart('text', 'first');
  const last = formatDataStreamPart('text', 'second\u2028g:literal\u2029i:literal');

  const records = [
    tool,
    formatDataStreamPart('reasoning', 'SYNTHETIC_PRIVATE'),
    formatDataStreamPart('reasoning_signature', { signature: 'SYNTHETIC_PRIVATE' }),
    first,
    formatDataStreamPart('redacted_reasoning', { data: 'SYNTHETIC_PRIVATE' }),
    last,
  ];
  modelParts = batched ? [records.join('')] : records;

  const start = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

  // The mock enqueues synchronously. Advance time when the route encodes each public chunk.
  const times = batched
    ? new Map([[tool + first + last, firstMs]])
    : new Map([
        [tool, toolMs],
        [first, firstMs],
        [last, lastMs],
      ]);

  const observed: number[] = [];
  const encode = TextEncoder.prototype.encode;

  const encoder = vi.spyOn(TextEncoder.prototype, 'encode').mockImplementation(function (this: TextEncoder, input) {
    const elapsed = times.get(input ?? '');

    if (elapsed !== undefined) {
      observed.push(elapsed);
      clock.mockReturnValue(start + elapsed);
    }

    return encode.call(this, input);
  });

  try {
    // A text-only build would otherwise trigger missing-file continuations and replay the mock.
    const { stream } = await invoke('Describe a synthetic example. Do not create files.');
    expect(boundary.streamText).toHaveBeenCalledTimes(1);

    const publicRecords = stream.split('\n').filter((line) => /^(?:9|0):/.test(line));
    expect(publicRecords).toEqual([tool.trimEnd(), first.trimEnd(), last.trimEnd()]);
    expect(stream).not.toContain('SYNTHETIC_PRIVATE');

    const closed = log.mock.calls
      .flat()
      .find((value) => typeof value === 'string' && value.includes('"chat.stream.closed"'));

    expect(observed).toEqual(batched ? [firstMs] : [toolMs, firstMs, lastMs]);
    expect(JSON.parse(closed)).toMatchObject({ premierContenuMs: firstMs });
  } finally {
    encoder.mockRestore();
    clock.mockRestore();
    log.mockRestore();
  }
});

test('keeps provider failure diagnostics out of English wire and handler logs', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

  try {
    boundary.streamText.mockRejectedValueOnce(new Error('SYNTHETIC_PRIVATE'));

    const { stream } = await invoke(englishPrompt, {}, 'synthetic-conversation', 'en');
    expect(stream).toContain('UNKNOWN');
    expect(stream).not.toContain('SYNTHETIC_PRIVATE');
    expect(JSON.stringify(log.mock.calls)).not.toContain('SYNTHETIC_PRIVATE');
    expect(JSON.stringify(boundary.api.mock.calls)).not.toContain('SYNTHETIC_PRIVATE');
  } finally {
    log.mockRestore();
  }
});

test.each(['fr', 'en'])(
  'streams SaaS files and prose through the route without another model turn (%s)',
  async (language) => {
    const docs = '# Setup\n~~~sh\nnpm start\n~~~\n```ts\nconst bad = ;\n```';

    const parts = [
      'Before <boltArtifact id="saas" title="SaaS">',
      '<boltAction type="file" filePath="src/server.ts">import "./billing";</boltAction>',
      '<boltAction type="file" filePath="README.md">' + docs.slice(0, 11),
      docs.slice(11) + '</boltAction>',
      '<boltAction type="file" filePath="src/billing.ts">export const amount=1;</boltAction>',
      '</boltArtifact> After',
    ];
    modelParts = parts.map((part) => formatDataStreamPart('text', part));

    const prompt =
      language === 'fr'
        ? 'Créez un tableau de bord SaaS avec facturation, pages d’administration et analyses de projet'
        : 'Create a SaaS dashboard with billing, admin pages and project analytics';

    const { stream } = await invoke(prompt, {}, undefined, language);
    const writes: string[] = [];

    const parser = new StreamingMessageParser({
      callbacks: { onActionClose: ({ action }) => writes.push(action.content) },
    });

    let content = '';
    let prose = '';

    const progress: number[] = [];

    for (const line of stream.split('\n')) {
      if (!line.startsWith('0:')) {
        continue;
      }

      content += JSON.parse(line.slice(2));
      prose += parser.parse('saas', content);
      progress.push(writes.length);
    }
    expect(prose).toContain('Before');
    expect(prose).toContain('After');
    expect(writes).toEqual(['import "./billing";\n', docs + '\n', 'export const amount=1;\n']);
    expect(progress).toContain(1);
    expect(progress).toContain(2);
    expect(boundary.streamText).toHaveBeenCalledTimes(1);
    expect(boundary.quota).toHaveBeenCalledTimes(1);
  },
);
