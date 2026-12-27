import type { ActionFunctionArgs } from 'react-router';
import { expect, it, vi } from 'vitest';
import { action } from './api.llmcall';

const { capture } = vi.hoisted(() => ({ capture: vi.fn() }));
vi.mock('ai', () => ({ generateText: capture }));
vi.mock('~/lib/.server/llm/stream-text', () => ({ streamText: capture }));
vi.mock('~/lib/.server/require-session', () => ({ requireWebSession: async () => ({}) }));
vi.mock('~/lib/modules/llm/manager', () => ({
  LLMManager: { getInstance: () => ({ updateModelList: async () => [{ name: 'test', provider: 'local' }] }) },
}));
vi.mock('~/utils/constants', () => ({ PROVIDER_LIST: [{ name: 'local', getModelInstance: () => ({}) }] }));
vi.mock('~/lib/.server/llm/model-compat', () => ({ removeUnsupportedModelSettings: (model: unknown) => model }));

it.each([false, true])('propagates disconnect during auxiliary call (stream=%s)', async (streamOutput) => {
  const controller = new AbortController();

  const request = new Request('http://localhost/api/llmcall', {
    method: 'POST',
    body: JSON.stringify({ message: 'test', model: 'test', provider: { name: 'local' }, streamOutput }),
    signal: controller.signal,
  });

  let observed: AbortSignal | undefined;
  capture.mockImplementationOnce(async ({ abortSignal }) => {
    observed = abortSignal;
    controller.abort();

    return { textStream: new ReadableStream({ start: (stream) => stream.close() }) };
  });
  await action({ request, params: {}, context: {} } as ActionFunctionArgs);
  expect(observed).toBe(request.signal);
  expect(observed?.aborted).toBe(true);
});
