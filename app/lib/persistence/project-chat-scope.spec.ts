import { afterEach, expect, it, vi } from 'vitest';
import { bindHistoryViewer, historyRecordId } from './project-chat-scope';
import {
  clearProjectIdeMemoryCacheForTest,
  getProjectIdeMemory,
  getProjectIdeMemoryStorageKey,
  getProjectIdeMemorySync,
  saveProjectIdeMemory,
  flushProjectIdeMemorySaves,
  observeChatConflict,
} from './projectIdeMemory';

afterEach(() => {
  bindHistoryViewer();
  clearProjectIdeMemoryCacheForTest();
  vi.unstubAllGlobals();
});

it('keeps the active project cache and its local key separate for each viewer', async () => {
  const request = vi.fn(async () =>
    Response.json({ ideState: { projectId: 'p', state: { chat: { id: 'thread', messages: [] } } } }),
  );
  vi.stubGlobal('fetch', request);
  bindHistoryViewer('first');

  const key = getProjectIdeMemoryStorageKey('p');
  await getProjectIdeMemory('p');
  expect(getProjectIdeMemorySync('p')?.chat?.id).toBe('thread');
  bindHistoryViewer('second');
  expect(getProjectIdeMemoryStorageKey('p')).not.toBe(key);
  expect(getProjectIdeMemorySync('p')).toBeUndefined();
  await getProjectIdeMemory('p');
  expect(request).toHaveBeenCalledTimes(2);
});

it('keeps the pending turn with its owner when the viewer changes during debounce', async () => {
  const request = vi.fn();
  vi.stubGlobal('fetch', request);
  bindHistoryViewer('first');

  const recover = vi.fn();
  const stop = observeChatConflict('p', recover, 'first', 'c');
  const messages = [{ id: 'one', role: 'user' as const, content: 'draft' }];

  const pending = saveProjectIdeMemory('p', { chat: { messages } }, undefined, {
    viewerId: 'first',
    conversationId: 'c',
  });

  const rejected = expect(pending).rejects.toMatchObject({ status: 412 });
  stop();
  bindHistoryViewer('second');
  await flushProjectIdeMemorySaves();
  await rejected;
  expect(request).not.toHaveBeenCalled();
  expect(recover).toHaveBeenCalledWith(expect.objectContaining({ messages }));
  expect(getProjectIdeMemorySync('p')).toBeUndefined();
});

it('keeps project and conversation identity distinct in a viewer database', () => {
  const record = historyRecordId('thread', 'p', 'viewer', 'c');
  expect(record).not.toBe(historyRecordId('thread', 'q', 'viewer', 'c'));
  expect(record).not.toBe(historyRecordId('thread', 'p', 'viewer', 'other'));
  expect(record).not.toBe(historyRecordId('thread', 'p', 'viewer'));
});
