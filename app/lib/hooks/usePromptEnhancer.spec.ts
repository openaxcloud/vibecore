/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { usePromptEnhancer } from './usePromptEnhancer';
import { toast } from '~/components/ui/use-toast';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: { language: 'fr' } }) }));
vi.mock('~/components/ui/use-toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const provider = { name: 'Test', staticModels: [] };

it('never overwrites a newer draft even if the old transport ignores cancellation', async () => {
  let finish!: (response: Response) => void;

  const network = vi.fn<typeof fetch>(
    () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      }),
  );
  vi.stubGlobal('fetch', network);

  const apply = vi.fn();
  const { result } = renderHook(usePromptEnhancer);

  await act(async () => {
    const previous = result.current.enhancePrompt('Original', apply, 'test', provider);
    result.current.resetEnhancer();
    finish(new Response('Late'));
    await previous;
  });

  expect(network.mock.calls[0][1]?.signal?.aborted).toBe(true);
  expect(apply).not.toHaveBeenCalled();
  expect(toast.success).not.toHaveBeenCalled();
  expect(toast.error).not.toHaveBeenCalled();
  expect(result.current.enhancingPrompt).toBe(false);
});

it.each([true, false])('only applies complete UTF-8 once, interrupted=%s', async (interrupted) => {
  const text = 'Érable 🌿';
  const bytes = new TextEncoder().encode(text);

  let stream!: ReadableStreamDefaultController<Uint8Array>;

  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      stream = controller;
    },
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(body)),
  );

  const apply = vi.fn();
  const { result } = renderHook(usePromptEnhancer);

  await act(async () => {
    const pending = result.current.enhancePrompt('Original', apply, 'test', provider);
    stream.enqueue(bytes.slice(0, -1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(apply).not.toHaveBeenCalled();

    if (interrupted) {
      stream.error(new Error('fixture'));
    } else {
      stream.enqueue(bytes.slice(-1));
      stream.close();
    }

    await pending;
  });

  expect(apply.mock.calls).toEqual(interrupted ? [] : [[text]]);
  expect(toast.success).toHaveBeenCalledTimes(interrupted ? 0 : 1);
  expect(toast.error).toHaveBeenCalledTimes(interrupted ? 1 : 0);
});
