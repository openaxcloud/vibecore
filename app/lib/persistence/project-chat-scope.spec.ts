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

it('keeps the acknowledged layout and next If-Match when a history reload finishes after a PUT', async () => {
  bindHistoryViewer('viewer');

  let version = 7;
  let reads = 0;
  let release!: () => void;

  const delayed = new Promise<void>((resolve) => {
    release = resolve;
  });

  const writes: Array<[string | null, unknown]> = [];

  let ui: { agentWidth: number; selectedFile?: string } = { agentWidth: 400 };

  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const snapshot = Response.json({ ideState: { projectId: 'p', version, state: { ui } } });

    if (init.method !== 'PUT') {
      if (++reads === 2) {
        await delayed;
      }

      return snapshot;
    }

    const match = new Headers(init.headers).get('if-match');
    const patch = (JSON.parse(String(init.body)) as { state: { ui: Partial<typeof ui> } }).state.ui;
    writes.push([match, patch]);

    if (match !== '"' + version + '"') {
      return Response.json(await snapshot.json(), { status: 412 });
    }

    ui = { ...ui, ...patch };
    version++;

    return Response.json({}, { headers: { etag: '"' + version + '"' } });
  });

  await getProjectIdeMemory('p');

  const reload = getProjectIdeMemory('p', undefined, { viewerId: 'viewer' });
  const resize = saveProjectIdeMemory('p', { ui: { agentWidth: 500 } });
  await flushProjectIdeMemorySaves();
  await resize;

  const select = saveProjectIdeMemory('p', { ui: { selectedFile: 'local.ts' } });
  release();

  const restored = await reload;
  await flushProjectIdeMemorySaves();
  await select;

  expect(writes).toEqual([
    ['"7"', { agentWidth: 500 }],
    ['"8"', { selectedFile: 'local.ts' }],
  ]);
  expect(getProjectIdeMemorySync('p')?.ui).toEqual({ agentWidth: 500, selectedFile: 'local.ts' });
  expect(reads).toBe(2);
  expect(restored.ui).toEqual({ agentWidth: 500, selectedFile: 'local.ts' });
});

it.each([
  'before',
  'after',
  'different viewer',
  'different project',
  'different thread',
  'nonempty',
  'conflict',
  'detached',
  'unversioned',
])('keeps a debounced conversation reset scoped to its exact destination (%s)', async (change) => {
  bindHistoryViewer('viewer');

  const messages = [{ role: 'user' as const, id: 'u', content: 'example' }];

  const request = vi.fn(async (_url: string, init: RequestInit) => {
    if (change === 'conflict' && new Headers(init.headers).has('if-match')) {
      return Response.json(
        {
          ideState: {
            projectId: 'p',
            version: 2,
            state: { chat: { metadata: { aiConversationId: 'other' }, messages } },
          },
        },
        { status: 412, headers: { etag: '"2"' } },
      );
    }

    return change === 'unversioned' ? Response.json({}) : Response.json({}, { headers: { etag: '"1"' } });
  });
  vi.stubGlobal('fetch', request);

  const recover = vi.fn();

  let off = observeChatConflict('p', recover, 'viewer', 'old');

  const initial = saveProjectIdeMemory('p', { chat: { metadata: { aiConversationId: 'old' }, messages } });
  await flushProjectIdeMemorySaves();
  await initial;
  request.mockClear();

  const pending = Promise.allSettled([
    saveProjectIdeMemory('p', { chat: { metadata: {} } }),
    saveProjectIdeMemory('p', { chat: { messages: change === 'nonempty' ? messages : [], clearMessages: true } }),
    saveProjectIdeMemory('p', { chat: { metadata: { aiConversationId: 'new' } } }),
  ]);

  if (change !== 'after') {
    off();

    if (change === 'different viewer') {
      bindHistoryViewer('second');
    }

    if (change !== 'detached') {
      off = observeChatConflict(
        change === 'different project' ? 'q' : 'p',
        vi.fn(),
        change === 'different viewer' ? 'second' : 'viewer',
        change === 'different thread' ? 'other' : 'new',
      );
    }
  }

  await flushProjectIdeMemorySaves();

  const results = await pending;
  off();

  if (change === 'before' || change === 'after' || change === 'conflict') {
    expect(request).toHaveBeenCalledTimes(1);

    const [url, init] = request.mock.calls[0];
    expect(url).toBe('/api/projects/p/ide-state');
    expect(init.method).toBe('PUT');
    expect(new Headers(init.headers).get('if-match')).toBe('"1"');
    expect(JSON.parse(String(init.body)).state.chat).toMatchObject({
      messages: [],
      clearMessages: true,
      metadata: { aiConversationId: 'new' },
    });
  } else {
    expect(request).not.toHaveBeenCalled();
  }

  const success = change === 'before' || change === 'after';
  expect(results).toEqual(
    Array(3).fill(
      success
        ? { status: 'fulfilled', value: undefined }
        : { status: 'rejected', reason: expect.objectContaining({ status: 412 }) },
    ),
  );
});
