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
it('blocks divergent non-prefix user replacements without writing either over the other', async () => {
  const left = { ...user, content: 'replacement alpha' };
  const right = { ...user, content: 'different beta' };
  const { read, recovery, versions } = await race([user, partial], [right, partial]);
  await expect(save([left, partial])).rejects.toMatchObject({ status: 412 });
  expect(read()).toEqual([right, partial]);
  expect(recovery).toHaveBeenCalledWith(expect.objectContaining({ messages: [left, partial] }));
  expect(versions).toEqual(['"1"']);
});

it('keeps distinct user edits to different rows across another local snapshot', async () => {
  const left = { ...user, content: 'replacement alpha' };
  const right = { ...other, content: 'different beta' };
  const { read, recovery } = await race([user, other], [user, right]);
  await save([left, other]);
  await save([left, other]);
  expect(read()).toEqual([left, right]);
  expect(recovery).not.toHaveBeenCalled();
});

it('keeps a concurrent attachment while editing the same text', async () => {
  const left = { ...user, content: 'replacement alpha' };
  const right = { ...user, experimental_attachments: [{ name: 'remote.txt', url: 'data:text/plain,remote' }] };
  const { read } = await race([user], [right]);
  await save([left]);
  expect(read()).toEqual([{ ...right, content: left.content }]);
});

const file = { name: 'original.txt', url: 'data:text/plain,original' };
const attached = { ...user, experimental_attachments: [file] };
it('merges nested metadata independently and keeps remote attachments on replay', async () => {
  const left = { ...user, content: 'edited', metadata: { local: 1 } };
  const right = { ...attached, metadata: { remote: 2 } };
  const { read, recovery } = await race([user], [right]);
  await save([left]);
  await save([left]);
  expect(read()).toEqual([{ ...attached, content: 'edited', metadata: { local: 1, remote: 2 } }]);
  expect(recovery).not.toHaveBeenCalled();
});
it.each([true, false])('respects an explicit attachment removal (local=%s)', async (local) => {
  const edited = { ...attached, content: 'edited' };
  const { read } = await race([attached], [local ? edited : user]);
  await save([local ? user : edited]);
  await save([local ? user : edited]);
  expect(read()).toEqual([{ ...user, content: 'edited' }]);
});
it.each([[user], [], [{ ...user, experimental_attachments: [] }]])(
  'refuses deletion against a concurrently replaced attachment %j',
  async (...messages) => {
    const right = { ...user, experimental_attachments: [{ ...file, name: 'changed.txt' }] };
    const { read, recovery, versions } = await race([attached], [right]);
    await expect(save(messages)).rejects.toMatchObject({ status: 412 });
    expect(read()).toEqual([right]);
    expect(recovery).toHaveBeenCalledWith(expect.objectContaining({ messages }));
    expect(versions).toEqual(['"1"']);
  },
);

it('keeps terminal annotations when the renderer sends a delayed sample', async () => {
  const done = { ...final, annotations: [{ type: 'streamTerminal', status: 'complete' }] };
  const { read } = await race([user], [user, partial]);
  await save([user, done]);
  await save([user, partial]);
  expect(read()).toEqual([user, done]);
});

it('accepts regenerated SDK revision IDs for the same assistant stream while preserving its fields', async () => {
  const sample = { ...partial, revisionId: 'sample', metadata: { source: 'server' } };

  const completed = {
    ...final,
    revisionId: 'completed',
    annotations: [{ type: 'streamTerminal', status: 'complete' }],
  };

  const { read, recovery } = await race([user], [user, sample]);
  await save([user, completed]);

  const rerender = { ...completed, revisionId: 'rerender' };
  await save([user, rerender]);
  expect(read()[1]).toMatchObject({ ...final, metadata: sample.metadata, annotations: completed.annotations });
  expect(recovery).not.toHaveBeenCalled();
});

it('still rejects incompatible metadata on the same assistant stream', async () => {
  const sample = { ...partial, revisionId: 'sample', metadata: { source: 'server' } };
  const completed = { ...final, revisionId: 'completed', metadata: { source: 'local' } };
  const { read } = await race([user], [user, sample]);
  await expect(save([user, completed])).rejects.toMatchObject({ status: 412 });
  expect(read()).toEqual([user, sample]);
});

it('keeps a terminal save without SDK revisionId after acknowledging the empty frame', async () => {
  const empty = { ...reply(''), revisionId: 'empty' };
  const sample = { ...partial, revisionId: 'sample' };
  const completed = { ...final, annotations: [{ type: 'streamTerminal', status: 'complete' }] };
  const { read, recovery } = await race([user, empty], [attached, sample, other]);
  await save([user, completed]);
  await save([user, completed]);
  expect(read()).toMatchObject([attached, completed, other]);
  expect(recovery).not.toHaveBeenCalled();
});
