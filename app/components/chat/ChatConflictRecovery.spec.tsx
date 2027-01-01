/** @vitest-environment jsdom */
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ChatConflictRecovery } from './ChatConflictRecovery';
import { firstIdeaLayout } from '~/lib/chat/first-idea-layout';
import { firstIdeaDigest } from '~/lib/chat/first-idea-provenance';
import { chatDraftKey } from '~/lib/persistence/chat-conflict-draft';
import { observeChatConflict } from '~/lib/persistence/projectIdeMemory';
import { normalizeProjectPrompt } from '~/utils/prompt-validation';

let locale = 'fr';
vi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: { language: locale } }) }));
vi.mock('./Markdown', () => ({ Markdown: () => null }));
vi.mock('~/lib/persistence/projectIdeMemory', () => ({ observeChatConflict: vi.fn() }));

afterEach(() => {
  cleanup();
  locale = 'fr';
  sessionStorage.clear();
  vi.resetAllMocks();
});

it.each([
  ['fr', 'French', 'Créer un carnet\n  de thé'],
  ['en', 'English', 'Create a notebook\n  for tea'],
])('recovers the exact first idea layout in %s', async (lang, language, original) => {
  locale = lang;

  const prefix = '[Language: ' + language + ']\n\n';
  const validated = normalizeProjectPrompt(original);
  expect(validated).not.toBe(original);

  const content = prefix + validated;

  const binding = {
    messageId: 'u',
    offset: prefix.length,
    contentSha256: firstIdeaDigest(content, prefix.length),
    layout: firstIdeaLayout(original, validated),
  };

  const message = { id: 'u', role: 'user' as const, content };
  const boundMessage = { ...message, firstIdeaProvenance: binding };
  HTMLDialogElement.prototype.showModal = vi.fn();
  vi.mocked(observeChatConflict).mockImplementationOnce((_id, receive) => {
    receive(lang === 'fr' ? { messages: [boundMessage] } : { messages: [message], firstProjectIdea: binding });
    return vi.fn();
  });
  render(<ChatConflictRecovery host={null} projectId="p" viewerId="me" input="draft" />);

  const box = await screen.findByRole<HTMLTextAreaElement>('textbox', { hidden: true });
  expect(box.value).toBe('draft\n\n' + original);
  expect(sessionStorage.getItem(sessionStorage.key(0)!)).toBe(box.value);
});

it.each(['French', 'English'])(
  'keeps user text and removes the verified %s prompt envelope from recovery',
  async (language) => {
    const prefix = '[Language: ' + language + ']\n\n<vibecore_project_brief>Internal</vibecore_project_brief>\n\n';
    const literal = '[Language: English]\n\nKeep these words';
    const content = prefix + literal;

    const message = {
      id: 'u',
      role: 'user' as const,
      content,
      firstIdeaProvenance: {
        messageId: 'u',
        offset: prefix.length,
        contentSha256: firstIdeaDigest(content, prefix.length),
      },
    };
    HTMLDialogElement.prototype.showModal = vi.fn();
    vi.mocked(observeChatConflict).mockImplementationOnce((_id, receive) => {
      receive({ messages: [message] });
      return vi.fn();
    });

    const host = document.createElement('div');
    const view = render(<ChatConflictRecovery host={host} projectId="p" viewerId="me" input="draft" />);
    await waitFor(() => expect(host.querySelector('button')).toBeTruthy());
    view.rerender(<ChatConflictRecovery host={null} projectId="p" viewerId="me" input="draft" />);
    expect(host.querySelector('button')).toBeNull();
    expect(observeChatConflict).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByRole('textbox', { hidden: true })).toBeTruthy());
    expect((screen.getByRole('textbox', { hidden: true }) as HTMLTextAreaElement).value).toBe('draft\n\n' + literal);
    expect(sessionStorage.getItem(sessionStorage.key(0)!)).toBe('draft\n\n' + literal);
  },
);
it.each([
  '[Language: French]\n\nVous êtes ici',
  'Literal [Model: mine] and [Provider: own]',
  'Before <vibecore_project_brief>mine</vibecore_project_brief> after',
  'Use User prompt: as a label',
])('retains unbound literal %s', async (content) => {
  HTMLDialogElement.prototype.showModal = vi.fn();
  vi.mocked(observeChatConflict).mockImplementationOnce((_id, receive) => {
    receive({ messages: [{ id: 'u', role: 'user', content }] });
    return vi.fn();
  });
  render(<ChatConflictRecovery host={null} projectId="p" viewerId="me" input="" />);

  const box = await screen.findByRole('textbox', { hidden: true });
  expect((box as HTMLTextAreaElement).value).toBe(content);
});

const props = { host: null, conversationId: 'c', projectId: 'p', viewerId: 'me', input: 'same' };
const ack = { projectId: 'p', viewerId: 'me', conversationId: 'c', messageId: 'u1', content: 'same' };
const key = chatDraftKey('p', 'me', 'c')!;
const full = 'same\n\nsame\n\nsame\n\npartial';
const remaining = 'same\n\nsame\n\npartial';

function conflict(confirmed = new Set(['u1'])) {
  HTMLDialogElement.prototype.showModal = vi.fn();
  vi.mocked(observeChatConflict).mockImplementationOnce((_id, receive) => {
    receive(
      {
        id: 'chat',
        metadata: { aiConversationId: 'c' },
        messages: [
          { id: 'u1', role: 'user', content: 'same' },
          { id: 'u2', role: 'user', content: 'same' },
          { id: 'a', role: 'assistant', content: 'partial' },
        ],
      },
      confirmed,
    );

    return vi.fn();
  });
}

function visibleText() {
  return (screen.getByRole('textbox', { hidden: true }) as HTMLTextAreaElement).value;
}

it.each(['before', 'after'])('keeps input, second prompt, reply and legacy draft with ACK %s conflict', (order) => {
  sessionStorage.setItem(key, 'legacy');
  conflict();

  const view = render(<ChatConflictRecovery {...props} ack={order === 'before' ? ack : undefined} />);

  if (order === 'after') {
    expect(visibleText()).toBe('legacy\n\n' + full);
    view.rerender(<ChatConflictRecovery {...props} input="later" ack={ack} />);
  }

  const expected = order === 'after' ? 'legacy\n\nsame\n\nlater\n\nsame\n\npartial' : 'legacy\n\n' + remaining;
  expect(visibleText()).toBe(expected);
  expect(screen.getByText('Rouvrir la dernière version')).toBeTruthy();
  expect(sessionStorage.getItem(key)).toBe(expected);
  view.unmount();
  render(<ChatConflictRecovery {...props} ack={ack} />);
  expect(visibleText()).toBe(expected);
});

it.each([
  { projectId: 'other' },
  { viewerId: 'other' },
  { conversationId: 'other' },
  { messageId: 'u2' },
  { content: 'same ' },
])('retains unproven text for a different ACK %o', (change) => {
  conflict();
  render(<ChatConflictRecovery {...props} ack={{ ...ack, ...change }} />);
  expect(visibleText()).toBe(full);
});

it('does not use a transcript ACK alone or rewrite a reloaded string', () => {
  conflict(new Set());

  const view = render(<ChatConflictRecovery {...props} ack={ack} />);
  expect(visibleText()).toBe(full);
  view.unmount();
  render(<ChatConflictRecovery {...props} ack={ack} />);
  expect(visibleText()).toBe(full);
});

it('keeps recovery in the dialog when saving is unavailable', () => {
  conflict();

  const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('quota');
  });

  try {
    render(<ChatConflictRecovery {...props} ack={ack} />);
    expect(visibleText()).toBe(remaining);
    expect(screen.getByText(/Copiez le texte/)).toBeTruthy();
    expect(sessionStorage.getItem(key)).toBeNull();
  } finally {
    write.mockRestore();
  }
});

it('never overwrites a changed storage slot on a late ACK', () => {
  conflict();

  const view = render(<ChatConflictRecovery {...props} />);
  sessionStorage.setItem(key, 'newer draft');
  view.rerender(<ChatConflictRecovery {...props} ack={ack} />);
  expect(sessionStorage.getItem(key)).toBe('newer draft');
  expect(visibleText()).toBe(remaining);
});

it.each([{ viewerId: 'other' }, { conversationId: 'other' }])(
  'keeps a delayed conflict in its original scope after %o',
  (change) => {
    const view = render(<ChatConflictRecovery {...props} input="original" />);
    const receive = vi.mocked(observeChatConflict).mock.calls[0][1];

    view.rerender(<ChatConflictRecovery {...props} {...change} input="later" />);
    receive({
      metadata: { aiConversationId: 'c' },
      messages: [{ id: 'u1', role: 'user', content: 'same' }],
    });
    expect(screen.queryByRole('textbox', { hidden: true })).toBeNull();
    expect(sessionStorage.getItem(key)).toBe('original\n\nsame');
    expect(sessionStorage.length).toBe(1);
    view.rerender(<ChatConflictRecovery {...props} input="later" ack={ack} />);
    expect(visibleText()).toBe('original\n\nsame');
  },
);

it('preserves the unscoped legacy copy separately', () => {
  const legacy = chatDraftKey('p', 'me')!;
  sessionStorage.setItem(legacy, 'legacy');
  conflict();

  const view = render(<ChatConflictRecovery {...props} ack={ack} />);
  expect(visibleText()).toBe(remaining);
  expect(sessionStorage.getItem(legacy)).toBe('legacy');
  view.rerender(<ChatConflictRecovery {...props} conversationId={undefined} />);
  expect(visibleText()).toBe('legacy');
});

it('keeps a later composer edit when the response and receipt arrive', () => {
  HTMLDialogElement.prototype.showModal = vi.fn();

  const view = render(<ChatConflictRecovery {...props} input="" />);
  const receive = vi.mocked(observeChatConflict).mock.calls[0][1];
  view.rerender(<ChatConflictRecovery {...props} input="same" />);
  act(() => {
    receive(
      {
        metadata: { aiConversationId: 'c' },
        messages: [
          { id: 'u1', role: 'user', content: 'same' },
          { id: 'a', role: 'assistant', content: 'partial' },
        ],
      },
      new Set(['u1']),
    );
  });
  view.rerender(<ChatConflictRecovery {...props} ack={ack} />);
  expect(visibleText()).toBe('same\n\npartial');
  expect(sessionStorage.getItem(key)).toBe('same\n\npartial');
});

it.each(['early', 'late'])('removes an empty recovery slot after an %s receipt', (order) => {
  HTMLDialogElement.prototype.showModal = vi.fn();

  const host = document.createElement('div');
  const empty = { ...props, host, input: '' };
  const view = render(<ChatConflictRecovery {...empty} ack={order === 'early' ? ack : undefined} />);
  const receive = vi.mocked(observeChatConflict).mock.calls[0][1];
  act(() =>
    receive(
      {
        id: 'thread',
        metadata: { aiConversationId: 'c' },
        messages: [{ id: 'u1', role: 'user', content: 'same' }],
      },
      new Set(['u1']),
    ),
  );
  view.rerender(<ChatConflictRecovery {...empty} ack={ack} />);
  expect(sessionStorage.getItem(key)).toBeNull();
  expect(host.querySelector('button')).toBeNull();
  expect(screen.getByText('Rouvrir la dernière version')).toBeTruthy();
  view.unmount();
  render(<ChatConflictRecovery {...empty} />);
  expect(host.querySelector('button')).toBeNull();
});
