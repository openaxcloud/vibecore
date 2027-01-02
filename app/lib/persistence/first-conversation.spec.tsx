/** @vitest-environment jsdom */
import { cleanup, render, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { bindHistoryViewer } from './project-chat-scope';
import {
  clearProjectIdeMemoryCacheForTest,
  flushProjectIdeMemorySaves,
  getProjectIdeMemory,
  getProjectIdeMemoryStorageKey,
  observeChatConflict,
  saveProjectIdeMemory,
} from './projectIdeMemory';
import { useChatHistory } from './useChatHistory';
import { ChatConflictRecovery } from '~/components/chat/ChatConflictRecovery';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: { language: 'en' } }) }));
vi.mock('~/components/chat/Markdown', () => ({ Markdown: () => null }));
vi.mock('~/lib/runtime/RuntimeAdapterProvider', () => ({ runtimeAdapter: { workdir: '/home/project' } }));
vi.mock('~/lib/stores/workbench', () => ({ workbenchStore: { files: { get: () => ({}) } } }));
vi.mock('~/lib/stores/logs', () => ({ logStore: { logError: vi.fn() } }));
vi.mock('./serveur-fil-projet', () => ({ completerFilSiVide: vi.fn() }));
vi.mock('react-router', async (importOriginal) => {
  const params = new URLSearchParams();
  const navigate = vi.fn();

  return {
    ...(await importOriginal<typeof import('react-router')>()),
    useLoaderData: () => ({ projectId: 'demo', viewerId: 'reader' }),
    useNavigate: () => navigate,
    useSearchParams: () => [params, navigate],
  };
});

const project = 'demo';
const viewer = 'reader';
const greeting = { id: 'g', role: 'assistant' as const, content: 'hello' };
const turn = { id: 'u', role: 'user' as const, content: 'demo' };
const metadata = { aiConversationId: 'c' };

afterEach(() => {
  cleanup();
  clearProjectIdeMemoryCacheForTest();
  bindHistoryViewer();
  localStorage.clear();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

it.each(['observer first', 'metadata first'])('saves the greeting then the first turn (%s)', async (order) => {
  const writes: RequestInit[] = [];
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    if (init.method === 'PUT') {
      writes.push(init);

      return Response.json({}, { headers: { etag: '"' + (writes.length + 1) + '"' } });
    }

    return Response.json({ ideState: { projectId: project, state: { chat: { messages: [greeting] } }, version: 1 } });
  });

  const history = renderHook(() => useChatHistory());
  await waitFor(() => expect(history.result.current.ready).toBe(true));

  const props = { projectId: project, viewerId: viewer, input: '', host: null };
  const view = render(<ChatConflictRecovery {...props} />);
  const initial = history.result.current.storeMessageHistory(history.result.current.initialMessages);
  const mount = () => view.rerender(<ChatConflictRecovery {...props} conversationId="c" />);

  if (order === 'observer first') {
    mount();
  }

  const assignment = saveProjectIdeMemory(project, { chat: { metadata } });
  const saved = Promise.allSettled([initial, assignment]);

  if (order === 'metadata first') {
    mount();
  }

  await flushProjectIdeMemorySaves(project);
  expect((await saved).map((result) => result.status)).toEqual(['fulfilled', 'fulfilled']);
  expect(writes).toHaveLength(1);
  expect(JSON.parse(String(writes[0].body)).state.chat).toMatchObject({ messages: [greeting], metadata });

  const next = history.result.current.storeMessageHistory([greeting, turn]);
  await flushProjectIdeMemorySaves(project);
  await next;
  expect(writes.map((write) => new Headers(write.headers).get('if-match'))).toEqual(['"1"', '"2"']);
  expect(JSON.parse(String(writes[1].body)).state.chat).toMatchObject({ messages: [greeting, turn], metadata });
});

it.each(['missing', 'matching', 'foreign', 'changed', 'cleared', 'newer', 'other conversation', 'no conversation'])(
  'restores only a newer continuation of the same project thread (%s)',
  async (kind) => {
    bindHistoryViewer(viewer);

    const key = getProjectIdeMemoryStorageKey(project);
    const messages = [greeting, turn];
    const id = 'project:demo';

    const local = {
      updatedAt: '2025-01-02',
      chat: { id, metadata: kind === 'no conversation' ? {} : metadata, messages },
    };
    localStorage.setItem(key, JSON.stringify(local));

    const remote = kind === 'cleared' ? [] : kind === 'changed' ? [{ ...greeting, content: 'edited' }] : [greeting];

    const chat = {
      id: kind === 'matching' ? id : kind === 'foreign' ? 'other' : undefined,
      metadata:
        kind === 'other conversation' ? { aiConversationId: 'other' } : kind === 'no conversation' ? {} : metadata,
      messages: remote,
    };

    const state = { updatedAt: kind === 'newer' ? '2025-01-03' : '2025-01-01', chat };
    vi.stubGlobal('fetch', async () => Response.json({ ideState: { projectId: project, version: 1, state } }));

    const history = renderHook(() => useChatHistory());
    await waitFor(() => expect(history.result.current.ready).toBe(true));

    const expected = kind === 'matching' || kind === 'missing' ? messages : remote;
    expect(history.result.current.initialMessages).toEqual(expected);
    expect(JSON.parse(localStorage.getItem(key)!).chat.messages).toEqual(expected);
  },
);

it.each([
  'initial',
  'different thread',
  'different project',
  'different viewer',
  'user turn',
  'already assigned',
  'conflict',
  'cold conflict',
])('binds only an unassigned greeting to its first conversation (%s)', async (kind) => {
  bindHistoryViewer(viewer);

  const transport = vi.fn(async (_url: string, init: RequestInit) => {
    if (kind.endsWith('conflict')) {
      const writing = init.method === 'PUT';
      const chat = { messages: [greeting], metadata: writing ? { aiConversationId: 'other' } : undefined };

      return Response.json(
        { ideState: { projectId: project, state: { chat }, version: writing ? 2 : 1 } },
        { status: writing ? 412 : 200 },
      );
    }

    return Response.json({});
  });
  vi.stubGlobal('fetch', transport);

  if (kind === 'conflict') {
    await getProjectIdeMemory(project);
    transport.mockClear();
  }

  const release = observeChatConflict(project, vi.fn(), viewer, kind === 'already assigned' ? 'old' : undefined);
  const initial = saveProjectIdeMemory(project, { chat: { messages: [kind === 'user turn' ? turn : greeting] } });
  release();

  const detach = observeChatConflict(
    kind === 'different project' ? 'other' : project,
    vi.fn(),
    kind === 'different viewer' ? 'other' : viewer,
    kind === 'different thread' ? 'other' : 'c',
  );

  try {
    const assignment = saveProjectIdeMemory(project, { chat: { metadata } });
    const saved = Promise.allSettled([initial, assignment]);
    await flushProjectIdeMemorySaves(project);

    if (kind !== 'initial') {
      expect(await saved).toMatchObject(Array(2).fill({ status: 'rejected', reason: { status: 412 } }));
      expect(transport).toHaveBeenCalledTimes(kind.endsWith('conflict') ? 1 : 0);

      if (kind === 'conflict') {
        expect(new Headers(transport.mock.calls[0][1].headers).get('if-match')).toBe('"1"');
      }

      return;
    }

    expect((await saved).map((result) => result.status)).toEqual(['fulfilled', 'fulfilled']);

    const next = saveProjectIdeMemory(project, { chat: { messages: [turn] } }, undefined, {
      viewerId: viewer,
      conversationId: 'c',
    });
    await flushProjectIdeMemorySaves(project);
    await next;
    expect(transport).toHaveBeenCalledTimes(2);

    const cached = JSON.parse(localStorage.getItem(getProjectIdeMemoryStorageKey(project))!);
    expect(cached.chat.messages).toEqual([greeting, turn]);
  } finally {
    detach();
  }
});
