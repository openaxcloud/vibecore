/** @vitest-environment jsdom */
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ChatConflictRecovery } from './ChatConflictRecovery';
import { firstIdeaDigest } from '~/lib/chat/first-idea-provenance';
import { observeChatConflict } from '~/lib/persistence/projectIdeMemory';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: { language: 'fr' } }) }));
vi.mock('./Markdown', () => ({ Markdown: () => null }));
vi.mock('~/lib/persistence/projectIdeMemory', () => ({ observeChatConflict: vi.fn() }));

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.resetAllMocks();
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
