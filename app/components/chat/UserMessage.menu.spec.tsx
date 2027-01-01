/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UserMessage } from './UserMessage';
import { DELAI_APPUI_LONG_MS, menuDeMessageOuvert } from './message-context-menu';
import { firstIdeaDigest, type FirstIdeaProvenance } from '~/lib/chat/first-idea-provenance';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: { language: 'fr' } }) }));
vi.mock('./Markdown', () => ({
  Markdown: ({ children }: { children: string }) => (
    <p>
      {children}
      <a href="#details">Détails</a>
    </p>
  ),
}));

function Message({
  array = false,
  content = 'Un message utilisateur',
  id = 'a',
  editable = true,
  mobile = false,
  firstIdeaProvenance = undefined as FirstIdeaProvenance | undefined,
}) {
  return (
    <div className={mobile ? 'bolt-responsive-ide-mobile' : ''}>
      <div className="bolt-chat-message-row" tabIndex={0} data-testid="row">
        <UserMessage
          content={array ? [{ type: 'text', text: content }] : content}
          firstIdeaProvenance={firstIdeaProvenance}
          parts={undefined}
          messageId={id}
          canEdit={editable}
        />
      </div>
      <button>Autre cible</button>
    </div>
  );
}

function open() {
  const row = screen.getByTestId('row');
  row.focus();
  fireEvent.keyDown(row, { key: 'F10', shiftKey: true });

  return row;
}

function pointer(target: Element, type: string, clientY = 100) {
  const event = new Event(type, { bubbles: true });
  Object.assign(event, { pointerType: 'touch', button: 0, isPrimary: true, pointerId: 1, clientX: 150, clientY });
  fireEvent(target, event);
}
afterEach(() => {
  cleanup();
  menuDeMessageOuvert.set(null);
  vi.useRealTimers();
});

describe('menu du vrai message utilisateur', () => {
  it.each([false, true])('renders only verified first-idea spacing, array=%s', (array) => {
    const prefix = 'Brief\n';
    const content = prefix + 'Mes recettes\n\n avec du thé';

    const binding = {
      messageId: 'a',
      offset: prefix.length,
      contentSha256: firstIdeaDigest(content, prefix.length),
      layout: '#  #\n\n\n  # # #',
    };

    const view = render(<Message array={array} content={content} firstIdeaProvenance={binding} />);
    const bubble = () => view.container.querySelector('.bolt-user-message-bubble')?.textContent;
    expect(bubble()).toBe('Mes  recettes\n\n\n  avec du thé');
    view.rerender(<Message array={array} id="other" content={content} firstIdeaProvenance={binding} />);
    expect(bubble()).toContain(content);
  });

  it('garde le menu d’un très long message dans la zone mobile visible', () => {
    render(<Message mobile content={'Long message '.repeat(3000)} />);

    const row = screen.getByTestId('row');
    vi.spyOn(row, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 390,
      height: 5000,
      right: 390,
      bottom: 5000,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    open();
    expect(Number.parseFloat(screen.getByRole('menu').style.top)).toBeLessThan(window.innerHeight);
  });
  it('ferme au Tab et permet de rouvrir avec la touche Menu contextuel', () => {
    render(<Message />);

    const row = open();
    fireEvent.keyDown(document.activeElement!, { key: 'Tab' });
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.keyDown(row, { key: 'ContextMenu' });
    expect(screen.getByRole('menu')).toBeTruthy();

    for (const key of ['ArrowUp', 'ArrowDown', 'Home', 'End']) {
      fireEvent.keyDown(screen.getByRole('menu'), { key });
      expect(document.activeElement?.tagName).toBe('BUTTON');
    }
  });

  it.each([false, true])('ouvre depuis la ligne avec Maj+F10, puis restitue le focus (tableau=%s)', (array) => {
    render(<Message array={array} />);

    const row = open();
    const menu = screen.getByRole('menu');
    expect(menu.closest('.bolt-user-message-bubble')).toBeNull();
    expect(menu.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(row);
  });
  it('ne vole pas Entrée ou Espace à un lien du message', () => {
    render(<Message />);

    for (const key of ['Enter', ' ']) {
      expect(fireEvent.keyDown(screen.getByRole('link'), { key })).toBe(true);
    }
    expect(screen.queryByRole('menu')).toBeNull();
  });
  it('keeps a literal model label editable without provenance', () => {
    render(<Message content="[Model: hidden]" />);
    expect(screen.getByText('[Model: hidden]')).toBeTruthy();
    open();
    expect(screen.getByRole('menu')).toBeTruthy();
  });
  it('ne consomme pas le raccourci sans texte éditable', () => {
    render(<Message content="" />);
    expect(fireEvent.keyDown(screen.getByTestId('row'), { key: 'F10', shiftKey: true })).toBe(true);
    expect(menuDeMessageOuvert.get()).toBeNull();
  });
  it.each(['offset alone', 'wrong id', 'changed content', 'changed offset'])(
    'keeps the whole restored draft in the bubble and editor (%s)',
    (reason) => {
      const content = 'Keep the beginning of this restored draft.';

      const binding = {
        messageId: reason === 'wrong id' ? 'other' : 'a',
        offset: reason === 'changed offset' ? 10 : 9,
        contentSha256: firstIdeaDigest(reason === 'changed content' ? content + '!' : content, 9),
      };
      const restored = JSON.parse(
        JSON.stringify({
          content,
          firstIdeaOffset: 9,
          firstIdeaProvenance: reason === 'offset alone' ? undefined : binding,
        }),
      );

      const edited = vi.fn();
      window.addEventListener('vibecore:edit-message', edited);

      try {
        render(
          <div className="bolt-chat-message-row" tabIndex={0} data-testid="row">
            <UserMessage {...restored} parts={undefined} messageId="a" canEdit />
          </div>,
        );
        expect(screen.getByText(content, { exact: false })).toBeTruthy();
        open();
        fireEvent.click(screen.getByRole('button', { name: /Modifier/ }));
        expect(edited.mock.calls[0][0].detail.text).toBe(content);
      } finally {
        window.removeEventListener('vibecore:edit-message', edited);
      }
    },
  );
  it.each(['French', 'English'])('réédite exactement la première idée marquée (%s)', (language) => {
    const prefix = `[Language: ${language}]\n\n<vibecore_project_brief>Generated</vibecore_project_brief>\n\n`;

    const idea =
      '[Language: English]\n\n<vibecore_project_brief>example</vibecore_project_brief>\n\n<vibecore_project_brief>';

    const edited = vi.fn();
    window.addEventListener('vibecore:edit-message', edited);

    try {
      render(
        <Message
          content={prefix + idea}
          firstIdeaProvenance={{
            messageId: 'a',
            offset: prefix.length,
            contentSha256: firstIdeaDigest(prefix + idea, prefix.length),
          }}
        />,
      );
      open();
      fireEvent.click(screen.getByRole('button', { name: /Modifier/ }));
      expect(edited.mock.calls[0][0].detail.text).toBe(idea);
    } finally {
      window.removeEventListener('vibecore:edit-message', edited);
    }
  });

  it('conserve le rendu historique quand la provenance est absente', () => {
    render(
      <Message content={'[Language: English]\n\n<vibecore_project_brief>Generated</vibecore_project_brief>\n\nIdea'} />,
    );
    expect(screen.getByText(/Language: English/).textContent).toContain('Idea');
  });

  it('ferme après édition sans voler le focus choisi par le composeur', () => {
    render(<Message />);

    const target = screen.getByRole('button', { name: 'Autre cible' });
    const edit = vi.fn(() => target.focus());
    window.addEventListener('vibecore:edit-message', edit);

    try {
      open();
      fireEvent.click(screen.getByRole('button', { name: /Modifier/ }));
      expect(edit).toHaveBeenCalledOnce();
      expect(screen.queryByRole('menu')).toBeNull();
      expect(document.activeElement).toBe(target);
    } finally {
      window.removeEventListener('vibecore:edit-message', edit);
    }
  });
  it('ne ressuscite pas un menu après changement de projet et remontage du même id', () => {
    const first = render(<Message />);
    open();
    expect(screen.getByRole('menu')).toBeTruthy();
    first.unmount();
    render(<Message />);
    expect(screen.queryByRole('menu')).toBeNull();
  });
  it('ferme quand édition devient indisponible sans rouvrir au rétablissement', () => {
    const view = render(<Message />);
    open();
    expect(screen.getByRole('menu')).toBeTruthy();
    view.rerender(<Message editable={false} />);
    view.rerender(<Message />);
    expect(screen.queryByRole('menu')).toBeNull();
  });
  it('ouvre sur appui long dans la gouttière mobile, puis Échap revient à la ligne', () => {
    vi.useFakeTimers();
    render(<Message mobile />);

    const row = screen.getByTestId('row');
    row.focus();
    pointer(row, 'pointerdown');
    act(() => vi.advanceTimersByTime(DELAI_APPUI_LONG_MS + 1));

    const menu = screen.getByRole('menu');
    expect(menu.parentElement?.className).toBe('bolt-responsive-ide-mobile');
    expect(fireEvent(row, new Event('touchend', { bubbles: true, cancelable: true }))).toBe(false);
    expect(screen.getByRole('menu')).toBe(menu);
    expect(document.activeElement).toBe(menu);
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(document.activeElement?.tagName).toBe('BUTTON');
    expect(fireEvent(document.activeElement!, new Event('touchend', { bubbles: true, cancelable: true }))).toBe(true);
    fireEvent.keyDown(menu, { key: 'Escape' });
    expect(document.activeElement).toBe(row);
  });
  it('annule un appui lors du changement de message et ne rouvre pas son ancien id', () => {
    vi.useFakeTimers();

    const view = render(<Message />);
    pointer(document.querySelector('.bolt-user-message')!, 'pointerdown');
    view.rerender(<Message id="b" />);
    act(() => vi.advanceTimersByTime(DELAI_APPUI_LONG_MS + 1));
    expect(menuDeMessageOuvert.get()).toBeNull();
    view.rerender(<Message />);
    expect(screen.queryByRole('menu')).toBeNull();
  });
  it('annule un appui quand le doigt défile', () => {
    vi.useFakeTimers();
    render(<Message mobile />);

    const row = screen.getByTestId('row');
    pointer(row, 'pointerdown');
    pointer(row, 'pointermove', 150);
    act(() => vi.advanceTimersByTime(DELAI_APPUI_LONG_MS + 1));
    expect(screen.queryByRole('menu')).toBeNull();
    expect(fireEvent(row, new Event('touchend', { bubbles: true, cancelable: true }))).toBe(true);
  });
});
