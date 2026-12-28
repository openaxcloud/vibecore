import type { Message } from 'ai';
import { afterEach, expect, it, vi } from 'vitest';
import {
  clearProjectIdeMemoryCacheForTest,
  getProjectIdeMemory,
  saveProjectIdeMemory,
  setProjectIdeMemorySaveDebounceMsForTest,
  observeChatConflict,
} from './projectIdeMemory';

const id = 'project:stream';
const user: Message = { id: 'u', role: 'user', content: 'idea' };
const reply = (content: string): Message => ({ id: 'a', role: 'assistant', content });
const partial = reply('hello');
const final = reply('hello world');
const other = { ...user, id: 'b', content: 'another tab' };

const save = (messages: Message[], clearMessages = true) =>
  saveProjectIdeMemory(id, { chat: { id, messages, clearMessages } });

async function race(base: Message[], remote: Message[]) {
  setProjectIdeMemorySaveDebounceMsForTest(0);

  let messages = base;

  const versions: string[] = [];
  const recovery = vi.fn();
  observeChatConflict(id, recovery);
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    if (init.method === 'PUT') {
      versions.push(new Headers(init.headers).get('if-match')!);

      const patch = JSON.parse(String(init.body)).state.chat;

      if (versions.length === 1) {
        messages = remote;
      } else if (patch?.messages) {
        messages = patch.messages;
      }
    }

    return Response.json(
      { ideState: { version: 1 + versions.length, state: { chat: { id, messages } } } },
      { status: versions.length === 1 ? 412 : 200 },
    );
  });
  await getProjectIdeMemory(id);

  return { read: () => messages, versions, recovery };
}
afterEach(() => {
  clearProjectIdeMemoryCacheForTest();
  vi.unstubAllGlobals();
});

it.each([true, false])('rebases an assistant continuation with an unacknowledged id (replace %s)', async (full) => {
  const { read, recovery, versions } = await race([user], [user, partial]);
  await save([user, final], full);
  expect(read()).toEqual([user, final]);
  expect(recovery).not.toHaveBeenCalled();
  expect(versions).toEqual(['"1"', '"2"']);
});
it('never rolls a longer reply back on delayed hydration or replay', async () => {
  const { read } = await race([user], [user, final, other]);
  await save([user, partial]);
  await save([user, partial]);
  await save([user, final]);
  expect(read()).toEqual([user, final, other]);
});
it('preserves a remote edit with a local continuation on repeated snapshots', async () => {
  const edited = { ...user, content: 'renamed' };
  const { read } = await race([user, partial], [edited, partial, other]);
  await save([user, final]);
  await save([user, final]);
  expect(read()).toEqual([edited, final, other]);
});
it('keeps concurrent first turns when both tabs started empty', async () => {
  const { read } = await race([], [other]);
  await save([user]);
  await save([user, final]);
  expect(read()).toEqual([other, user, final]);
});
it('blocks divergent assistant branches exactly once', async () => {
  const { read, recovery } = await race([user, partial], [user, reply('hello there')]);

  for (let i = 0; i < 2; i++) {
    await expect(save([user, final])).rejects.toMatchObject({ status: 412 });
  }
  expect(read()).toEqual([user, reply('hello there')]);
  expect(recovery).toHaveBeenCalledTimes(1);
});

it('rejects a prefix collision on a human message', async () => {
  const { read } = await race([], [user]);
  await expect(save([{ ...user, content: user.content + ' edited' }])).rejects.toMatchObject({ status: 412 });
  expect(read()).toEqual([user]);
});

it('does not extend a completed assistant from an unrelated snapshot', async () => {
  const done = { ...partial, annotations: [{ type: 'streamTerminal', status: 'complete' }] };
  const { read } = await race([user], [user, done]);
  await expect(save([user, final])).rejects.toMatchObject({ status: 412 });
  expect(read()).toEqual([user, done]);
});

it('does not restore a remotely deleted row when the local edit is unrelated', async () => {
  const { read } = await race([user, partial], [partial]);
  await save([user, final]);
  await save([user, final]);
  expect(read()).toEqual([final]);
});

it('ignores a delayed assistant sample after the longer save was acknowledged', async () => {
  const { read } = await race([user], [user, partial]);
  await save([user, final]);
  await save([user, partial]);
  expect(read()).toEqual([user, final]);
});

it('keeps a streamed answer next to its user when another tab appends a prompt', async () => {
  const { read } = await race([user], [user, other]);
  await save([user, final]);
  expect(read()).toEqual([user, final, other]);
});
