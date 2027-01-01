/** @vitest-environment jsdom */
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ChatConflictRecovery } from './ChatConflictRecovery';
import { acceptPromptReceipt } from './prompt-receipt';
import { chatDraftKey } from '~/lib/persistence/chat-conflict-draft';
import {
  clearProjectIdeMemoryCacheForTest,
  getProjectIdeMemory,
  saveProjectIdeMemory,
  setProjectIdeMemorySaveDebounceMsForTest,
} from '~/lib/persistence/projectIdeMemory';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: { language: 'fr' } }) }));
vi.mock('./Markdown', () => ({ Markdown: () => null }));

afterEach(() => {
  cleanup();
  clearProjectIdeMemoryCacheForTest();
  sessionStorage.clear();
  localStorage.clear();
  vi.unstubAllGlobals();
});

const context = { projectId: 'p', viewerId: 'me', conversationId: 'c' };
const props = { ...context, input: 'typed', host: null };
const chat = { id: 'thread', metadata: { aiConversationId: 'c' } };
const user = (id: string, revisionId = '1') => ({ id, role: 'user' as const, content: 'same', revisionId });
const reply = { id: 'a', role: 'assistant' as const, content: 'partial' };
const local = [user('one'), user('two'), reply];
const original = [...local, user('deleted')];
const remote = [user('one'), user('two', '2'), reply, user('deleted'), user('new')];
const key = chatDraftKey('p', 'me', 'c')!;
const value = () => screen.queryByRole<HTMLTextAreaElement>('textbox', { hidden: true })?.value;

function receipt(incomplete = false, messageId = 'one') {
  const submitted = { ...context, messageId, content: 'same' };
  const transcript = local.map((row) => ({ ...row, clientId: row.id }));
  const messages = local.map((row) => ({ ...row, conversationId: 'c', id: 'server-' + row.id }));
  const syncResults = messages.map(({ id }, i) => ({ id, stale: incomplete && i === 2 ? undefined : false }));
  const response = { viewerId: 'me', conversation: { projectId: 'p', id: 'c' }, messages, syncResults };

  return acceptPromptReceipt({ current: submitted }, submitted, transcript, response, context)?.ack;
}

async function install(wait?: () => Promise<void>) {
  HTMLDialogElement.prototype.showModal = vi.fn();
  setProjectIdeMemorySaveDebounceMsForTest(0);

  const request = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const writing = init?.method === 'PUT';

    if (writing) {
      await wait?.();
    }

    const version = writing ? 3 : 2;
    const state = { chat: { ...chat, messages: writing ? remote : original } };

    return Response.json(
      { ideState: { projectId: 'p', version, state } },
      {
        status: writing ? 412 : 200,
        headers: { etag: '"' + version + '"' },
      },
    );
  });
  vi.stubGlobal('fetch', request);
  await getProjectIdeMemory('p');

  return request;
}

const save = () =>
  saveProjectIdeMemory('p', { chat: { ...chat, messages: local, clearMessages: true } }, undefined, context);

it.each(['early', 'late', 'incomplete', 'divergent', 'edit'])('real persistence and dialog, %s ACK', async (order) => {
  const request = await install();
  const ack = receipt(order === 'incomplete', order === 'divergent' ? 'two' : 'one');
  const view = render(<ChatConflictRecovery {...props} ack={order === 'early' ? ack : undefined} />);
  await act(async () => {
    await expect(save()).rejects.toMatchObject({ status: 412 });
  });
  view.rerender(<ChatConflictRecovery {...props} input={order === 'edit' ? 'later' : 'typed'} ack={ack} />);
  expect(screen.getByText('Rouvrir la dernière version')).toBeTruthy();
  await expect(save()).rejects.toMatchObject({ status: 412 });
  expect(request).toHaveBeenCalledTimes(2);

  const expected = [
    'typed',
    ...(order === 'edit' ? ['later'] : []),
    ...(['incomplete', 'divergent'].includes(order) ? ['same'] : []),
    'same',
    'partial',
  ].join('\n\n');
  expect(value()).toBe(expected);
  expect(sessionStorage.getItem(key)).toBe(expected);
  view.unmount();
  clearProjectIdeMemoryCacheForTest();
  render(<ChatConflictRecovery {...props} ack={ack} />);
  expect(value()).toBe(expected);
});

it.each([{ projectId: 'q' }, { viewerId: 'other' }, { conversationId: 'd' }])(
  'delayed 412 across %o',
  async (change) => {
    let release!: () => void;
    let sent!: () => void;

    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started = new Promise<void>((resolve) => {
      sent = resolve;
    });
    await install(() => {
      sent();
      return gate;
    });

    const view = render(<ChatConflictRecovery {...props} />);
    const saving = save();
    await started;
    view.rerender(<ChatConflictRecovery {...props} {...change} input="other" />);
    release();
    await expect(saving).rejects.toMatchObject({ status: 412 });
    expect(value()).toBeUndefined();
    expect(sessionStorage.getItem(key)).toBe('typed\n\nsame\n\nsame\n\npartial');
    expect(sessionStorage.length).toBe(1);
  },
);

it.each(['me', 'other'])(
  'publishes the initiating draft after returning before a 412 through viewer %s',
  async (viewerId) => {
    let release!: () => void;
    let sent!: () => void;

    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started = new Promise<void>((resolve) => {
      sent = resolve;
    });
    const request = await install(() => {
      sent();
      return gate;
    });

    const host = document.createElement('div');
    const view = render(<ChatConflictRecovery {...props} host={host} ack={receipt()} />);
    const saving = save();
    await started;
    view.rerender(<ChatConflictRecovery {...props} host={host} projectId="q" viewerId={viewerId} input="other" />);
    expect(host.querySelector('button')).toBeNull();
    view.rerender(<ChatConflictRecovery {...props} host={host} input="" />);
    await act(async () => {
      release();
      await expect(saving).rejects.toMatchObject({ status: 412 });
    });
    expect(host.querySelector('button')?.textContent).toBe('Brouillon local');
    expect(value()).toBe('typed\n\nsame\n\npartial');
    expect(sessionStorage.getItem(key)).toBe(value());
    expect(request).toHaveBeenCalledTimes(2);
  },
);

it('reconciles a later receipt after returning without inferring identity from matching input', async () => {
  await install();

  const view = render(<ChatConflictRecovery {...props} input="same" />);
  await act(async () => {
    await expect(save()).rejects.toMatchObject({ status: 412 });
  });
  view.rerender(<ChatConflictRecovery {...props} projectId="q" />);
  view.rerender(<ChatConflictRecovery {...props} />);
  expect(value()).toBe('same\n\nsame\n\nsame\n\npartial');
  view.rerender(<ChatConflictRecovery {...props} ack={receipt()} />);
  expect(value()).toBe('same\n\nsame\n\npartial');
  expect(sessionStorage.getItem(key)).toBe(value());
});
