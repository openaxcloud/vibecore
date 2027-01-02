/** @vitest-environment jsdom */
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ChatConflictRecovery } from '~/components/chat/ChatConflictRecovery';
import { chatDraftKey } from '~/lib/persistence/chat-conflict-draft';
import { bindHistoryViewer } from '~/lib/persistence/project-chat-scope';
import {
  clearProjectIdeMemoryCacheForTest,
  flushProjectIdeMemorySaves,
  observeChatConflict,
  getProjectIdeMemory,
  getProjectIdeMemoryStorageKey,
  saveProjectIdeMemory,
  setProjectIdeMemorySaveDebounceMsForTest,
} from '~/lib/persistence/projectIdeMemory';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: { language: 'en' } }) }));
vi.mock('~/components/chat/Markdown', () => ({ Markdown: () => null }));

const project = 'demo';
const viewer = 'reader';
const greeting = { id: 'g', role: 'assistant' as const, content: 'hello' };
const turn = { id: 'a', role: 'assistant' as const, content: 'complete' };

afterEach(() => {
  cleanup();
  clearProjectIdeMemoryCacheForTest();
  bindHistoryViewer(undefined);
  localStorage.clear();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

it('shows a project draft only before the conversation is assigned', () => {
  const key = chatDraftKey(project, viewer)!;
  sessionStorage.setItem(key, 'demo draft');

  const props = { projectId: project, viewerId: viewer, input: '', host: document.createElement('div') };
  document.body.append(props.host);

  const view = render(<ChatConflictRecovery {...props} />);
  expect(screen.queryByRole('button', { name: 'Local draft' })).toBeTruthy();
  view.rerender(<ChatConflictRecovery {...props} conversationId="c" />);
  expect(screen.queryByRole('button', { name: 'Local draft' })).toBeNull();
  expect(sessionStorage.getItem(key)).toBe('demo draft');
  props.host.remove();
});

it('the legacy cache can still show only the greeting after successful staging', async () => {
  const legacy = getProjectIdeMemoryStorageKey(project);
  localStorage.setItem(legacy, JSON.stringify({ chat: { messages: [greeting] } }));
  bindHistoryViewer(viewer);

  const scoped = getProjectIdeMemoryStorageKey(project);
  expect(scoped).not.toBe(legacy);
  setProjectIdeMemorySaveDebounceMsForTest(0);

  const state = { chat: { messages: [greeting, turn] } };
  vi.stubGlobal('fetch', async () => Response.json({ ideState: { state, version: 1 } }));

  const saving = saveProjectIdeMemory(project, state, undefined, { viewerId: viewer });
  expect(JSON.parse(localStorage.getItem(scoped)!).chat.messages).toEqual([greeting, turn]);
  expect(JSON.parse(localStorage.getItem(legacy)!).chat.messages).toEqual([greeting]);
  await saving;
});

it.each([true, false])('reload with matching chat id = %s, same conversation and no 412', async (matching) => {
  bindHistoryViewer(viewer);

  const metadata = { aiConversationId: 'c' };
  const chat = { id: 'project:demo', metadata };
  const messages = [greeting, { id: 'u', role: 'user', content: 'demo' }];
  const key = getProjectIdeMemoryStorageKey(project);
  localStorage.setItem(key, JSON.stringify({ updatedAt: '2025-01-02', chat: { ...chat, messages } }));

  const state = {
    updatedAt: '2025-01-01',
    chat: { ...chat, id: matching ? chat.id : undefined, messages: [greeting] },
  };
  vi.stubGlobal('fetch', async () => Response.json({ ideState: { state, version: 1 } }));

  const result = await getProjectIdeMemory(project, undefined, { viewerId: viewer });
  expect(result.chat?.messages).toEqual(matching ? messages : [greeting]);
  expect(JSON.parse(localStorage.getItem(key)!).chat.messages).toEqual(result.chat?.messages);
});

it('rejects a pending greeting and the next turn locally when the first conversation is assigned', async () => {
  bindHistoryViewer(viewer);
  setProjectIdeMemorySaveDebounceMsForTest(1500);

  const transport = vi.fn(async () => Response.json({}));
  vi.stubGlobal('fetch', transport);

  const release = observeChatConflict(project, vi.fn(), viewer);
  const initial = saveProjectIdeMemory(project, { chat: { messages: [greeting] } });
  release();

  const detach = observeChatConflict(project, vi.fn(), viewer, 'c');

  try {
    const metadata = saveProjectIdeMemory(project, { chat: { metadata: { aiConversationId: 'c' } } });
    const results = Promise.allSettled([initial, metadata]);
    await flushProjectIdeMemorySaves(project);
    expect(await results).toMatchObject([
      { status: 'rejected', reason: { status: 412 } },
      { status: 'rejected', reason: { status: 412 } },
    ]);

    const update = saveProjectIdeMemory(project, { chat: { messages: [turn] } }, undefined, {
      viewerId: viewer,
      conversationId: 'c',
    });
    await expect(update).rejects.toMatchObject({ status: 412 });
    expect(transport).not.toHaveBeenCalled();

    const cached = JSON.parse(localStorage.getItem(getProjectIdeMemoryStorageKey(project))!);
    expect(cached.chat.messages).toEqual([greeting]);
  } finally {
    detach();
  }
});
