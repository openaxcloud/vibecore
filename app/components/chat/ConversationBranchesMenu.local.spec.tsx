/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, act } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, it, expect, vi } from 'vitest';
import { ConversationBranchesMenu } from './ConversationBranchesMenu';
import { readComposerDraft, writeComposerDraft } from './composer-draft';
import { createI18nInstance } from '~/lib/i18n/runtime';
import {
  clearProjectIdeMemoryCacheForTest,
  getProjectIdeMemorySync,
  saveProjectIdeMemory,
  setProjectIdeMemorySaveDebounceMsForTest,
} from '~/lib/persistence/projectIdeMemory';

const i18n = createI18nInstance('en');

const menu = (id: string) => (
  <I18nextProvider i18n={i18n}>
    <ConversationBranchesMenu projectId={id} />
  </I18nextProvider>
);

const open = async () => fireEvent.click(await screen.findByTitle('Browse conversation branches'));
const message = (id: string) => ({ id, role: 'user', content: id });
const calls: string[] = [];
beforeEach(() => {
  setProjectIdeMemorySaveDebounceMsForTest(0);
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push(method + ' ' + url);

    const key = url.split('/')[3];

    if (key === 'offline' && calls.filter((c) => c.includes('offline')).length <= 3) {
      return new Response('', { status: 503 });
    }

    const chat = {
      id: 'project:' + key,
      messages: [message('live-' + key)],
      conversations: [{ id: 'fork', title: 'Archive ' + key, messages: [message('old-' + key)] }],
    };

    return Response.json({ ideState: { version: 1, state: { chat } } });
  });
});
afterEach(() => {
  cleanup();
  clearProjectIdeMemoryCacheForTest();
  localStorage.clear();
  sessionStorage.clear();
  vi.unstubAllGlobals();
  expect(calls.splice(0).every((c) => /^(GET|PUT) \/api\/projects\/(a|b|offline)\/ide-state$/.test(c))).toBe(true);
});
it('rename updates visible title without remount', async () => {
  render(menu('a'));
  await open();
  fireEvent.click(screen.getByTitle('Rename branch'));

  const input = await screen.findByRole('textbox');
  fireEvent.change(input, { target: { value: 'Renamed' } });
  fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
  await waitFor(() => expect(getProjectIdeMemorySync('a')?.chat?.conversations?.[0].title).toBe('Renamed'));

  if (!screen.queryByRole('menu')) {
    await open();
  }

  expect(await screen.findByText('Renamed')).toBeTruthy();
});
it('select and return preserve messages and active row', async () => {
  render(menu('a'));
  await open();

  for (const [label, body] of [
    ['Archive a', 'old-a'],
    ['live-a', 'live-a'],
  ]) {
    fireEvent.click(screen.getByTitle('Switch to ' + label));
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(getProjectIdeMemorySync('a')?.chat?.messages?.map((m) => m.content)).toEqual([body]);
    await open();
    expect(screen.getByText(label).closest('li')?.dataset.active).toBe('true');
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
  }
});
it('keeps project drafts and lists isolated across a delayed 503 and return', async () => {
  writeComposerDraft('a', 'draft A');

  const view = render(menu('a'));
  await open();
  expect(screen.getByText('Archive a')).toBeTruthy();
  view.rerender(menu('offline'));
  expect.soft(screen.queryByText('Archive a')).toBeNull();
  expect.soft(screen.queryByRole('status')).toBeTruthy();
  await waitFor(() => expect(calls.filter((c) => c.includes('offline'))).toHaveLength(3), { timeout: 3000 });
  expect(screen.queryByText('Archive a')).toBeNull();

  const retry = await screen.findByRole('button', { name: /Try again/ });
  fireEvent.click(retry);
  await open();
  expect(screen.getByText('Archive offline')).toBeTruthy();
  view.rerender(menu('b'));
  expect(readComposerDraft('b')).toBeNull();
  writeComposerDraft('b', 'draft B');
  await open();
  expect(await screen.findByText('Archive b')).toBeTruthy();
  view.rerender(menu('a'));

  if (!screen.queryByRole('menu')) {
    await open();
  }

  expect(await screen.findByText('Archive a')).toBeTruthy();
  expect(readComposerDraft('a')).toBe('draft A');
});
it('empty new thread with archived conversation has no selected archive', async () => {
  const view = render(menu('a'));
  await open();
  view.unmount();
  await act(async () =>
    saveProjectIdeMemory('a', {
      chat: {
        id: 'project:a',
        messages: [],
        clearMessages: true,
        conversations: [{ id: 'project:a', title: 'Past', messages: [{ id: 'past', role: 'user', content: 'Past' }] }],
      },
    }),
  );
  render(menu('a'));
  await open();
  expect(getProjectIdeMemorySync('a')?.chat?.messages).toEqual([]);
  expect(screen.getByText('Past').closest('li')?.dataset.active).toBe('false');
});
