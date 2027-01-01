/**
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createRef, useContext, useRef, useState } from 'react';
import { I18nextProvider } from 'react-i18next';
import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MobileTerminalClose, MobileTerminalHost } from './MobileTerminalHost';
import { TerminalTabs } from './TerminalTabs';
import { restoreTerminalHostFocus } from './terminal-host-focus';
import { createI18nInstance } from '~/lib/i18n/runtime';
import { workbenchStore } from '~/lib/stores/workbench';

/*
 * Vitest resolves the server build, which registers panels after passive effects.
 * Exercise the same layout-effect registration as the browser.
 */
vi.mock('react-resizable-panels', async () => {
  const { createRequire } = await import('node:module');
  const entry = createRequire(import.meta.url).resolve('react-resizable-panels/package.json');

  return import(
    /* @vite-ignore */ entry.replace('package.json', 'dist/react-resizable-panels.browser.development.cjs.js')
  );
});

vi.mock('~/lib/hooks', () => ({ shortcutEventEmitter: { on: () => vi.fn() } }));
vi.mock('~/lib/stores/theme', async () => ({ themeStore: (await import('nanostores')).atom('dark') }));
vi.mock('~/lib/stores/workbench', async () => {
  const showTerminal = (await import('nanostores')).atom(true);
  return {
    workbenchStore: {
      showTerminal,
      toggleTerminal: vi.fn((visible: boolean) => showTerminal.set(visible)),
      detachTerminal: vi.fn(),
    },
  };
});
vi.mock('./Terminal', async () => {
  const React = await import('react');

  const Terminal = React.forwardRef(({ id }: { id: string }, ref) => {
    React.useImperativeHandle(ref, () => ({ getTerminal: () => ({ id }), reloadStyles: vi.fn() }));
    return <div data-testid={id} />;
  });
  Terminal.displayName = 'TestTerminal';

  return { Terminal };
});
vi.mock('./TerminalManager', () => ({ TerminalManager: () => null }));

/*
 * Keep the real resize library and a reactive visibility store. A mock collapse()
 * would mask the invalid sibling index in a one-panel group.
 */
function Host({ mobile }: { mobile: boolean }) {
  const [open, setOpen] = useState(true);
  const target = useRef<HTMLButtonElement>(null);

  return open ? (
    <PanelGroup direction="vertical">
      <TerminalTabs
        panelDefaultSize={100}
        paneId={mobile ? 'mobile-pane' : 'project-bottom-terminal'}
        handoffSlot={mobile ? 'editor' : 'bottom'}
        onClosePanel={(event) => {
          setOpen(false);
          restoreTerminalHostFocus(event.detail, () => target.current);
        }}
      />
    </PanelGroup>
  ) : (
    <button ref={target} type="button" onClick={() => setOpen(true)}>
      {mobile ? 'Previous tab' : 'Editor'}
    </button>
  );
}

beforeEach(() => {
  localStorage.clear();
  workbenchStore.showTerminal.set(true);
  vi.clearAllMocks();
});
afterEach(cleanup);

describe.each(['fr', 'en'] as const)('Shell close (%s)', (language) => {
  const close = language === 'fr' ? 'Fermer l’onglet' : 'Close tab';
  const more = language === 'fr' ? 'Plus d’actions du shell' : 'More Shell actions';

  describe.each(['mobile', 'bottom'])('%s', (host) => {
    it.each(['toolbar', 'menu'])(
      'returns keyboard focus via %s and reopens without expanding the editor terminal',
      async (action) => {
        const mobile = host === 'mobile';
        workbenchStore.showTerminal.set(false);
        render(
          <I18nextProvider i18n={createI18nInstance(language)}>
            <PanelGroup direction="vertical">
              <Panel defaultSize={100}>Editor</Panel>
              <PanelResizeHandle />
              <TerminalTabs />
            </PanelGroup>
            <section aria-label="Standalone">
              <Host mobile={mobile} />
            </section>
          </I18nextProvider>,
        );

        const standalone = within(screen.getByRole('region', { name: 'Standalone' }));
        const editorTerminal = screen.getAllByTestId('terminal-tabs-bar')[0].closest('[data-panel]');

        const expectIsolated = () => {
          expect(workbenchStore.showTerminal.get()).toBe(false);
          expect(workbenchStore.toggleTerminal).not.toHaveBeenCalledWith(true);
          expect(editorTerminal?.getAttribute('data-panel-size')).toBe('0.0');
        };

        expectIsolated();
        expect(standalone.getByTestId('terminal_0')).toBeTruthy();

        if (action === 'menu') {
          fireEvent.click(standalone.getByRole('button', { name: more }));
        }

        const button = standalone.getByRole(action === 'menu' ? 'menuitem' : 'button', { name: close });
        button.focus();
        fireEvent.click(button, { detail: 0 });
        expect(standalone.queryByTestId('terminal-tabs-bar')).toBeNull();
        expect(workbenchStore.detachTerminal).not.toHaveBeenCalled();
        expectIsolated();

        const target = standalone.getByRole('button', { name: mobile ? 'Previous tab' : 'Editor' });
        await waitFor(() => expect(document.activeElement).toBe(target));
        fireEvent.click(target);
        expect(standalone.getByTestId('terminal_0')).toBeTruthy();
        expect(standalone.queryByRole('menu')).toBeNull();
        expectIsolated();

        act(() => workbenchStore.showTerminal.set(true));
        expect(Number(editorTerminal?.getAttribute('data-panel-size'))).toBeGreaterThan(0);
        act(() => workbenchStore.showTerminal.set(false));
        expect(standalone.getByTestId('terminal-tabs-bar')).toBeTruthy();
      },
    );
  });
});

it('leaves pointer focus alone and respects a newer keyboard destination', async () => {
  render(
    <I18nextProvider i18n={createI18nInstance('en')}>
      <Host mobile={false} />
      <button type="button">Elsewhere</button>
    </I18nextProvider>,
  );

  fireEvent.click(screen.getByRole('button', { name: 'Close tab' }), { detail: 1 });
  await new Promise(requestAnimationFrame);
  expect(document.activeElement).toBe(document.body);
  fireEvent.click(screen.getByRole('button', { name: 'Editor' }));
  fireEvent.click(screen.getByRole('button', { name: 'Close tab' }), { detail: 0 });

  const elsewhere = screen.getByRole('button', { name: 'Elsewhere' });
  elsewhere.focus();
  await new Promise(requestAnimationFrame);
  expect(document.activeElement).toBe(elsewhere);
});

it('closes an extra shell locally without closing the host', () => {
  render(
    <I18nextProvider i18n={createI18nInstance('en')}>
      <Host mobile />
    </I18nextProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: /Open shell sessions/ }));
  fireEvent.click(screen.getByText('New Shell'));
  expect(screen.getByTestId('terminal_1')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Close tab' }));
  expect(screen.queryByTestId('terminal_1')).toBeNull();
  expect(screen.getByTestId('terminal_0')).toBeTruthy();
  expect(workbenchStore.detachTerminal).toHaveBeenCalledTimes(1);
});

it('still collapses and reopens the terminal beside the desktop editor', () => {
  render(
    <I18nextProvider i18n={createI18nInstance('en')}>
      <PanelGroup direction="vertical">
        <Panel defaultSize={66}>Editor</Panel>
        <PanelResizeHandle />
        <TerminalTabs />
      </PanelGroup>
    </I18nextProvider>,
  );

  const panel = screen.getByTestId('terminal-tabs-bar').closest('[data-panel]');
  fireEvent.click(screen.getByRole('button', { name: 'Close tab' }));
  expect(panel?.getAttribute('data-panel-size')).toBe('0.0');
  act(() => workbenchStore.showTerminal.set(true));
  expect(panel?.getAttribute('data-panel-size')).toBe('34.0');
});

function MobileShell() {
  const close = useContext(MobileTerminalClose);

  return (
    <PanelGroup direction="vertical">
      <TerminalTabs panelDefaultSize={100} paneId="mobile-pane" handoffSlot="editor" onClosePanel={close} />
    </PanelGroup>
  );
}

it.each([0, 1])('waits for the mobile successor and restores only keyboard focus (detail %i)', async (detail) => {
  const closeTab = vi.fn();
  const dock = createRef<HTMLDivElement>();

  const host = (activeTab: string) => (
    <I18nextProvider i18n={createI18nInstance('en')}>
      <MobileTerminalHost activeTab={activeTab} closeTab={closeTab} dock={dock}>
        {activeTab === 'terminal' && <MobileShell />}
        <div ref={dock}>
          <button type="button" aria-current={activeTab === 'agent' ? 'page' : undefined}>
            Agent
          </button>
        </div>
      </MobileTerminalHost>
    </I18nextProvider>
  );

  const { rerender } = render(host('terminal'));
  const close = screen.getByRole('button', { name: 'Close tab' });
  close.focus();
  fireEvent.click(close, { detail });
  expect(closeTab).toHaveBeenCalledExactlyOnceWith('terminal');
  await new Promise(requestAnimationFrame);
  expect(document.activeElement).toBe(close);
  rerender(host('agent'));
  await new Promise(requestAnimationFrame);
  expect(document.activeElement).toBe(detail === 0 ? screen.getByRole('button', { name: 'Agent' }) : document.body);
  expect(workbenchStore.detachTerminal).not.toHaveBeenCalled();
  expect(workbenchStore.toggleTerminal).not.toHaveBeenCalled();
});
