/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { toast } from '~/components/ui/use-toast';
import { usePromptEnhancer } from '~/lib/hooks/usePromptEnhancer';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: { language: 'fr' } }) }));
vi.mock('~/components/ui/use-toast', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it.each<[string, string, boolean]>([
  ['Créer un café ☕', '', false],
  ['編集する 🌱', '  \n', false],
  ['Dessine un vélo 🚲', 'Créer 東京 🚲', true],
])('handles the streamed enhancement for %s', async (idea, enhanced, succeeds) => {
  vi.useFakeTimers();

  const stream = new ReadableStream({
    start(controller) {
      for (const byte of new TextEncoder().encode(enhanced)) {
        controller.enqueue(Uint8Array.of(byte));
      }
      controller.close();
    },
  });

  const fetchMock = vi.fn().mockResolvedValue(new Response(stream));
  vi.stubGlobal('fetch', fetchMock);

  let input = idea;

  const { result } = renderHook(usePromptEnhancer);
  await act(async () => {
    await result.current.enhancePrompt(
      idea,
      (value) => {
        input = value;
      },
      'fixture',
      { name: 'fixture', staticModels: [] },
    );
    vi.runOnlyPendingTimers();
  });

  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/enhancer',
    expect.objectContaining({
      method: 'POST',
      body: expect.any(String),
    }),
  );
  expect(JSON.parse(fetchMock.mock.calls[0][1].body).message).toBe(idea);
  expect(input).toBe(succeeds ? enhanced : idea);
  expect(result.current.enhancingPrompt).toBe(false);
  expect(result.current.promptEnhanced).toBe(succeeds);
  expect(toast.success).toHaveBeenCalledTimes(succeeds ? 1 : 0);
  expect(toast.error).toHaveBeenCalledTimes(succeeds ? 0 : 1);
});
