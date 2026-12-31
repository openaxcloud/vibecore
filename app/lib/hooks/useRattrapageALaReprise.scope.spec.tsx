// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import type { Message } from 'ai';
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('~/lib/hooks/useMessageParser', () => ({ rejouerLeMessage: vi.fn() }));
vi.mock('~/lib/stores/workbench', () => ({ workbenchStore: { autoriserLaReprise: vi.fn() } }));
import { useRattrapageALaReprise } from './useRattrapageALaReprise';
import { workbenchStore } from '~/lib/stores/workbench';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});
describe('bounded transcript recovery scope', () => {
  it('starts B on visibility after Stop A and keeps B locked when A settles', async () => {
    const pending: Array<(response: Response) => void> = [];

    const fetchFixture = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          pending.push(resolve);
        }),
    );
    vi.stubGlobal('fetch', fetchFixture);

    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const apply = vi.fn();
    const messages: Message[] = [{ id: 'aimsg_user_A', role: 'user', content: 'A' }];

    const hook = renderHook(() =>
      useRattrapageALaReprise({
        enabled: true,
        projectId: 'project',
        isLoading: false,
        conversationId: () => 'same-conversation',
        messages: () => messages,
        appliquer: apply,
      }),
    );

    const finish = async (index: number, content: string) => {
      // Both responses could match the current transcript. Only the owner may apply it.
      const assistant = { id: 'aimsg_assistant', role: 'assistant', content };
      await act(async () => {
        pending[index](new Response(JSON.stringify({ messages: [...messages, assistant] })));
      });
    };

    act(() => hook.result.current.armer());
    expect(fetchFixture).toHaveBeenCalledTimes(1);
    act(() => hook.result.current.annuler());
    visibility.mockReturnValue('hidden');
    messages.push({ id: 'aimsg_user_B', role: 'user', content: 'B' });
    act(() => hook.result.current.armer());
    expect(fetchFixture).toHaveBeenCalledTimes(1);

    visibility.mockReturnValue('visible');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(fetchFixture).toHaveBeenCalledTimes(2);

    await finish(0, 'stale A');
    expect(apply).not.toHaveBeenCalled();
    expect(workbenchStore.autoriserLaReprise).not.toHaveBeenCalled();
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    expect(fetchFixture).toHaveBeenCalledTimes(2);

    await finish(1, 'current B');
    expect(apply).toHaveBeenCalledOnce();
    expect(apply).toHaveBeenCalledWith([
      ...messages,
      { id: 'aimsg_assistant', role: 'assistant', content: 'current B' },
    ]);
    expect(workbenchStore.autoriserLaReprise).toHaveBeenCalledOnce();
  });

  it.each(['project', 'conversation', 'unmount', 'stop', 'send', 'active'] as const)(
    'late server read after %s',
    async (action) => {
      let finish!: (response: Response) => void;
      let conversation = 'conversation-A';

      const fetchFixture = vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            finish = resolve;
          }),
      );
      vi.stubGlobal('fetch', fetchFixture);

      const apply = vi.fn();
      const messages: Message[] = [{ id: 'aimsg_user', role: 'user', content: 'fixture' }];

      const hook = renderHook(
        ({ projectId, isLoading }) =>
          useRattrapageALaReprise({
            enabled: true,
            projectId,
            isLoading,
            conversationId: () => conversation,
            messages: () => messages,
            appliquer: apply,
          }),
        { initialProps: { projectId: 'A', isLoading: false } },
      );
      act(() => hook.result.current.armer());
      expect(fetchFixture).toHaveBeenCalledOnce();

      if (action === 'project') {
        hook.rerender({ projectId: 'B', isLoading: false });
      }

      if (action === 'conversation') {
        conversation = 'conversation-B';
      }

      if (action === 'unmount') {
        hook.unmount();
      }

      if (action === 'send') {
        messages.push({ id: 'next-user', role: 'user', content: 'New request' });
        hook.rerender({ projectId: 'A', isLoading: true });
      }

      if (action === 'stop') {
        act(() => hook.result.current.annuler());
      }

      await act(async () => {
        finish(
          new Response(
            JSON.stringify({
              messages: [
                ...messages,
                { id: 'aimsg_assistant', role: 'assistant', content: 'Synthetic recovered response' },
              ],
            }),
            { status: 200 },
          ),
        );
        await Promise.resolve();
      });
      expect(apply).toHaveBeenCalledTimes(action === 'active' ? 1 : 0);
      expect(workbenchStore.autoriserLaReprise).toHaveBeenCalledTimes(action === 'active' ? 1 : 0);
      expect(fetchFixture).toHaveBeenCalledOnce();
    },
  );
});
