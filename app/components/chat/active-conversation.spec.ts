import { describe, expect, it, vi } from 'vitest';
import { dispatchAfterCreation, emptyProjectThread } from './active-conversation';
import { partagerLaCreation } from './creation-partagee';

function setup() {
  const creation = Promise.withResolvers<string>();
  const gate = { current: null as Promise<string> | null };
  const target = { generation: 0, operation: new AbortController(), id: undefined as string | undefined };

  const post = vi.fn(async () => {
    const id = await creation.promise;
    target.id = id;

    return id;
  });

  const ensure = () => partagerLaCreation(gate, post);
  const append = vi.fn(async (_message: unknown, _options: unknown) => 'sent');
  const attachment = { name: 'a.png', contentType: 'image/png', url: 'data:image/png;base64,YQ==' };
  const options = { experimental_attachments: [attachment] };
  const message = { role: 'user', content: 'synthetic', parts: [{ type: 'file', data: 'YQ==' }] };

  const send = () =>
    dispatchAfterCreation(
      () => ({ ...target }),
      ensure,
      () => append(message, options),
    );

  return { creation, target, ensure, append, post, send, options, message };
}

describe('dispatch after conversation creation', () => {
  it('a reset shares the empty creation without appending the old text or attachment', async () => {
    const { send, creation, target, ensure, post, append } = setup();
    const pending = send();

    target.operation.abort();
    target.generation++;

    const reset = ensure();
    creation.resolve('new');

    await expect(reset).resolves.toBe('new');
    await expect(pending).resolves.toBeUndefined();
    expect(append).not.toHaveBeenCalled();
    expect(post).toHaveBeenCalledTimes(1);
  });

  it.each(['stop', 'generation', 'replacement'])('rejects %s independently while waiting', async (change) => {
    const { send, target, creation, append } = setup();
    const pending = send();

    if (change === 'stop') {
      target.operation.abort();
    } else if (change === 'generation') {
      target.generation++;
    } else {
      target.operation = new AbortController();
    }

    creation.resolve('created');
    await pending;
    expect(append).not.toHaveBeenCalled();

    if (change === 'replacement') {
      expect(target.operation.signal.aborted).toBe(false);
    }
  });

  it('rejects a switched conversation even with the same generation and controller', async () => {
    const { target, append, message, options } = setup();
    target.id = 'old';

    const pending = dispatchAfterCreation(
      () => ({ ...target }),
      async () => 'old',
      () => append(message, options),
    );
    target.id = 'other';
    await pending;
    expect(append).not.toHaveBeenCalled();
  });

  it('waits for the first server id and dispatches exactly the original pair once', async () => {
    const { send, creation, append, message, options } = setup();
    const pending = send();
    expect(append).not.toHaveBeenCalled();
    creation.resolve('created');
    await expect(pending).resolves.toBe('sent');
    expect(append).toHaveBeenCalledExactlyOnceWith(message, options);
  });

  it('keeps the existing fallback when creation fails and the target is unchanged', async () => {
    const { target, append, message, options } = setup();
    await dispatchAfterCreation(
      () => ({ ...target }),
      async () => undefined,
      () => append(message, options),
    );
    expect(append).toHaveBeenCalledExactlyOnceWith(message, options);
  });
});

describe('reset before conversation creation', () => {
  it.each([false, true])('reopens only the active thread when dispatch is accepted = %s', async (accepted) => {
    const memory = await import('~/lib/persistence/projectIdeMemory');
    const id = 'reset-test';
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ ideState: null })),
    );
    memory.setProjectIdeMemorySaveDebounceMsForTest(0);

    try {
      const previous = { aiConversationId: 'old', selectedModel: 'test' };
      const old = { id: 'a', role: 'user' as const, content: 'before' };
      const next = { id: 'b', role: 'user' as const, content: 'after' };
      await memory.saveProjectIdeMemory(id, { chat: { metadata: previous, messages: [old] } });

      const thread = emptyProjectThread(previous);
      await memory.saveProjectIdeMemory(id, { chat: thread });
      expect(previous.aiConversationId).toBe('old');
      expect(thread.metadata).toEqual({ selectedModel: 'test' });
      await memory.saveProjectIdeMemory(id, { chat: { metadata: { ...thread.metadata, aiConversationId: 'new' } } });

      if (accepted) {
        await memory.saveProjectIdeMemory(id, { chat: { messages: [next] } });
      }

      await memory.saveProjectIdeMemory(id, {
        chat: { conversations: [{ id: 'archive', title: 'test', createdAt: '1', updatedAt: '1', messages: [old] }] },
      });
      memory.clearProjectIdeMemoryCacheForTest(id);

      const { chat } = await memory.getProjectIdeMemory(id);
      expect(chat?.messages).toEqual(accepted ? [next] : []);
      expect(chat?.metadata?.aiConversationId).toBe('new');
      expect(chat?.conversations?.[0].messages).toEqual([old]);
    } finally {
      memory.clearProjectIdeMemoryCacheForTest();
      vi.unstubAllGlobals();
    }
  });
});
