/** @vitest-environment jsdom */

import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: {} });

  return {
    searchParams: new URLSearchParams(),
    loaderData: {} as { id?: string; projectId?: string; viewerId?: string },
    completerFilSiVide: vi.fn(),
    getProjectIdeMemory: vi.fn(),
    getProjectIdeMemorySync: vi.fn(),
    saveProjectIdeMemory: vi.fn(),
    setSnapshot: vi.fn(async (..._args: unknown[]) => undefined),
    setMessages: vi.fn(async (..._args: unknown[]): Promise<void> => undefined),
    openDatabase: vi.fn(async () => ({ name: 'fil-serveur-spec-db' })),
    noop: vi.fn(),
  };
});

vi.mock('react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router')>();

  return {
    ...actual,
    useLoaderData: () => mocks.loaderData,
    useNavigate: () => mocks.noop,
    useSearchParams: () => [mocks.searchParams, mocks.noop],
  };
});

vi.mock('react-toastify', () => ({
  toast: { info: mocks.noop, error: mocks.noop, success: mocks.noop },
}));

vi.mock('~/lib/persistence/db', () => ({
  openDatabase: () => mocks.openDatabase(),
  getMessages: vi.fn(async () => undefined),
  getNextId: vi.fn(async () => 'chat-next'),
  getUrlId: vi.fn(async () => 'chat-url'),
  setMessages: (...a: unknown[]) => mocks.setMessages(...a),
  duplicateChat: vi.fn(),
  createChatFromMessages: vi.fn(),
  getSnapshot: vi.fn(async () => undefined),
  setSnapshot: mocks.setSnapshot,
}));

vi.mock('~/lib/persistence/projectIdeMemory', () => ({
  getProjectIdeMemorySync: mocks.getProjectIdeMemorySync,
  getProjectIdeMemory: (...a: unknown[]) => mocks.getProjectIdeMemory(...a),
  saveProjectIdeMemory: (...a: unknown[]) => mocks.saveProjectIdeMemory(...a),
}));

vi.mock('~/lib/persistence/serveur-fil-projet', () => ({
  completerFilSiVide: (...a: unknown[]) => mocks.completerFilSiVide(...a),
}));

vi.mock('~/lib/runtime/RuntimeAdapterProvider', () => ({
  runtimeAdapter: { workdir: '/home/project', createDirectory: mocks.noop, writeFile: mocks.noop },
}));
vi.mock('~/lib/stores/logs', () => ({ logStore: { logError: mocks.noop } }));
vi.mock('~/lib/stores/workbench', () => ({
  workbenchStore: { firstArtifact: undefined, files: { get: () => ({}) } },
}));
vi.mock('~/utils/projectCommands', () => ({
  detectProjectCommands: vi.fn(async () => []),
  createCommandActionsString: vi.fn(() => ''),
  escapeBoltActionAttribute: vi.fn((v: string) => v),
}));

import { chatDraftKey } from './chat-conflict-draft';
import { getMessages } from './db';
import { chatId, chatMetadata, useChatHistory } from '~/lib/persistence/useChatHistory';

describe('isolated actual history hook navigation race', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    chatId.set(undefined);
    chatMetadata.set(undefined);
    mocks.saveProjectIdeMemory.mockResolvedValue(undefined);
  });
  afterEach(cleanup);
  it.each([undefined, 'new'])('does not recover the previous server thread after a clear with id %s', async (id) => {
    mocks.loaderData = { projectId: 'A' };
    mocks.getProjectIdeMemory.mockResolvedValue({ chat: { id: 'project:A', messages: [] } });
    vi.mocked(getMessages).mockResolvedValueOnce({
      id: 'project:A',
      timestamp: new Date().toISOString(),
      messages: [],
      metadata: id ? { aiConversationId: id } : {},
      historyCleared: true,
    });

    const view = renderHook(() => useChatHistory());
    await waitFor(() => expect(view.result.current.ready).toBe(true));
    expect(view.result.current.initialMessages).toEqual([]);
    expect(chatMetadata.get()?.aiConversationId).toBe(id);
    expect(mocks.completerFilSiVide).not.toHaveBeenCalled();
  });

  it('waits for the empty row, invalidates older writes and ignores late recovery even without an id', async () => {
    mocks.loaderData = { projectId: 'A' };

    const memory = { chat: { id: 'branch-A', messages: [] } };
    mocks.getProjectIdeMemory.mockResolvedValue(memory);
    mocks.getProjectIdeMemorySync.mockReturnValue(memory);

    const view = renderHook(() => useChatHistory());
    await waitFor(() => expect(view.result.current.ready).toBe(true));

    const [, , restore, , adopt] = mocks.completerFilSiVide.mock.calls[0];
    const old = Promise.withResolvers<void>();
    const clear = Promise.withResolvers<void>();
    mocks.setMessages.mockClear().mockReturnValueOnce(old.promise).mockReturnValueOnce(clear.promise);
    mocks.saveProjectIdeMemory.mockClear();
    chatId.set(undefined);

    const messages = [{ id: 'a', role: 'user' as const, content: 'old' }];
    const pending = view.result.current.storeMessageHistory(messages);
    const done = vi.fn();

    await act(async () => {
      void view.result.current.clearProjectHistory({}).then(done);
      old.resolve();
      await pending;
      adopt('old');
      restore(messages);
    });

    expect(mocks.setMessages.mock.calls[1]).toMatchObject([
      expect.anything(),
      'branch-A',
      [],
      undefined,
      expect.anything(),
      undefined,
      {},
      true,
    ]);
    expect(done).not.toHaveBeenCalled();
    expect(mocks.saveProjectIdeMemory).not.toHaveBeenCalled();
    expect(view.result.current.initialMessages).toEqual([]);
    expect(chatMetadata.get()?.aiConversationId).toBeUndefined();
    clear.resolve();
    await waitFor(() => expect(done).toHaveBeenCalledOnce());
  });

  it('propagates a rejected reset transaction to the confirmation action', async () => {
    mocks.loaderData = { projectId: 'A' };
    mocks.getProjectIdeMemory.mockResolvedValue({ chat: { id: 'branch-A', messages: [] } });

    const view = renderHook(() => useChatHistory());
    await waitFor(() => expect(view.result.current.ready).toBe(true));

    const error = new Error('synthetic abort');
    mocks.setMessages.mockRejectedValueOnce(error);
    await act(async () => {
      await expect(view.result.current.clearProjectHistory({})).rejects.toBe(error);
    });
  });

  it.each(['owner', 'other'])(
    'keeps an empty server history after a conflict only for the affected viewer (%s)',
    async (viewerId) => {
      const key = chatDraftKey('A', 'owner')!;
      sessionStorage.setItem(key, 'draft');

      try {
        mocks.loaderData = { projectId: 'A', viewerId };
        mocks.getProjectIdeMemory.mockResolvedValue({ chat: { id: 'project:A', messages: [] } });
        mocks.completerFilSiVide.mockResolvedValue(undefined);

        const view = renderHook(() => useChatHistory());
        await waitFor(() => expect(view.result.current.ready).toBe(true));
        expect(getMessages).toHaveBeenCalledTimes(viewerId === 'owner' ? 0 : 1);
        expect(mocks.completerFilSiVide).toHaveBeenCalledTimes(viewerId === 'owner' ? 0 : 1);
        expect(view.result.current.initialMessages).toEqual([]);
      } finally {
        sessionStorage.removeItem(key);
      }
    },
  );
  it.each(['rerender', 'remount'] as const)(
    'departed project cannot overwrite current identity after %s',
    async (transition) => {
      let finishA!: (v: unknown) => void;

      const oldMemory = new Promise((resolve) => {
        finishA = resolve;
      });
      mocks.completerFilSiVide.mockResolvedValue(undefined);
      mocks.getProjectIdeMemory.mockImplementation((id: string) =>
        id === 'A'
          ? oldMemory
          : Promise.resolve({
              chat: {
                id: 'project:B',
                messages: [{ id: 'b1', role: 'user', content: 'B' }],
                metadata: { aiConversationId: 'conversation-B' },
              },
            }),
      );
      mocks.loaderData = { projectId: 'A' };

      const oldView = renderHook(() => useChatHistory());
      await waitFor(() => expect(mocks.getProjectIdeMemory).toHaveBeenCalledWith('A'));

      if (transition === 'remount') {
        oldView.unmount();
      }

      mocks.loaderData = { projectId: 'B' };

      const currentView = transition === 'remount' ? renderHook(() => useChatHistory()) : oldView;

      if (transition === 'rerender') {
        currentView.rerender();
      }

      await waitFor(() => expect(currentView.result.current.ready).toBe(true));
      expect(chatId.get()).toBe('project:B');
      await act(async () =>
        finishA({
          chat: {
            id: 'project:A',
            messages: [{ id: 'a1', role: 'user', content: 'A' }],
            metadata: { aiConversationId: 'conversation-A' },
          },
        }),
      );
      expect(chatId.get()).toBe('project:B');
      expect(chatMetadata.get()?.aiConversationId).toBe('conversation-B');
    },
  );
  it('late server fallback from unmounted A cannot adopt its conversation into B', async () => {
    const actual = await vi.importActual<typeof import('./serveur-fil-projet')>('./serveur-fil-projet');

    let finishServer!: (v: import('./serveur-fil-projet').FilServeur) => void;

    const server = new Promise<import('./serveur-fil-projet').FilServeur>((resolve) => {
      finishServer = resolve;
    });
    mocks.saveProjectIdeMemory.mockResolvedValue(undefined);
    mocks.completerFilSiVide.mockImplementation((messages, project, setter, _loader, adopt, identity) =>
      actual.completerFilSiVide(messages, project, setter, () => server, adopt, identity),
    );
    mocks.getProjectIdeMemory.mockImplementation((id: string) =>
      Promise.resolve({
        chat: { id: `project:${id}`, messages: id === 'A' ? [] : [{ id: 'b1', role: 'user', content: 'B' }] },
      }),
    );
    chatMetadata.set(undefined);
    mocks.loaderData = { projectId: 'A' };

    const oldView = renderHook(() => useChatHistory());
    await waitFor(() => expect(oldView.result.current.ready).toBe(true));
    oldView.unmount();
    mocks.loaderData = { projectId: 'B' };

    const currentView = renderHook(() => useChatHistory());
    await waitFor(() => expect(currentView.result.current.ready).toBe(true));
    expect(chatId.get()).toBe('project:B');
    await act(async () =>
      finishServer({ messages: [{ id: 'a1', role: 'assistant', content: 'A' }], conversationId: 'conversation-A' }),
    );
    expect(chatMetadata.get()?.aiConversationId).toBeUndefined();
    expect(mocks.saveProjectIdeMemory).not.toHaveBeenCalled();
    expect(currentView.result.current.initialMessages.map((message) => message.id)).toEqual(['b1']);
  });

  it('an obsolete memory rejection does not replace the active project or show a toast', async () => {
    let rejectA!: (reason: Error) => void;

    const oldMemory = new Promise((_resolve, reject) => {
      rejectA = reject;
    });
    mocks.completerFilSiVide.mockResolvedValue(undefined);
    mocks.getProjectIdeMemory.mockImplementation((id: string) =>
      id === 'A'
        ? oldMemory
        : Promise.resolve({ chat: { id: 'project:B', messages: [{ id: 'b1', role: 'user', content: 'B' }] } }),
    );
    mocks.loaderData = { projectId: 'A' };

    const oldView = renderHook(() => useChatHistory());
    oldView.unmount();
    mocks.loaderData = { projectId: 'B' };

    const currentView = renderHook(() => useChatHistory());
    await waitFor(() => expect(currentView.result.current.ready).toBe(true));
    await act(async () => rejectA(new Error('synthetic delayed read failure')));
    expect(chatId.get()).toBe('project:B');
    expect(mocks.noop).not.toHaveBeenCalled();
  });

  it.each(['before', 'during'] as const)(
    'a project change %s the IndexedDB save preserves the owner of the turn',
    async (timing) => {
      const memory = {
        chat: {
          id: 'branch-A',
          metadata: { aiConversationId: 'conversation-A' },
          messages: [{ id: 'hello', role: 'user', content: 'A only' }],
        },
      };
      mocks.loaderData = { projectId: 'A' };
      mocks.getProjectIdeMemory.mockResolvedValue(memory);
      mocks.getProjectIdeMemorySync.mockImplementation((id) => (id === 'A' ? memory : undefined));

      const view = renderHook(() => useChatHistory());
      await waitFor(() => expect(view.result.current.ready).toBe(true));

      const save = view.result.current.storeMessageHistory;

      let resume!: () => void;
      mocks.setMessages.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            resume = resolve;
          }),
      );

      const switchToB = () => {
        view.unmount();
        chatId.set('project:B');
        chatMetadata.set({ aiConversationId: 'conversation-B' });
      };

      if (timing === 'before') {
        switchToB();
      }

      const messages = [{ id: 'answer-A', role: 'assistant' as const, content: 'Finished A' }];
      const pending = save(messages);
      await waitFor(() => expect(resume).toBeTypeOf('function'));

      if (timing === 'during') {
        switchToB();
      }

      if (timing === 'before') {
        expect(mocks.setSnapshot).not.toHaveBeenCalled();
      } else {
        expect(mocks.setSnapshot).toHaveBeenCalledWith(expect.anything(), 'branch-A', expect.anything());
      }

      resume();
      await pending;
      expect(mocks.saveProjectIdeMemory).toHaveBeenCalledWith('A', {
        chat: expect.objectContaining({ id: 'branch-A', metadata: memory.chat.metadata, messages }),
      });
      expect(chatId.get()).toBe('project:B');
    },
  );
});
