/**
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { I18nextProvider } from 'react-i18next';
import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TerminalTabs } from './TerminalTabs';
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
  return open ? (
    <PanelGroup direction="vertical">
      <TerminalTabs
        panelDefaultSize={100}
        paneId={mobile ? 'mobile-pane' : 'project-bottom-terminal'}
        handoffSlot={mobile ? 'editor' : 'bottom'}
        onClosePanel={() => setOpen(false)}
      />
    </PanelGroup>
  ) : (
    <button type="button" onClick={() => setOpen(true)}>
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
    it.each(['toolbar', 'menu'])('returns to host via %s and can reopen', (action) => {
      const mobile = host === 'mobile';
      render(
        <I18nextProvider i18n={createI18nInstance(language)}>
          <Host mobile={mobile} />
        </I18nextProvider>,
      );
      expect(screen.getByTestId('terminal_0')).toBeTruthy();
      vi.clearAllMocks();

      if (action === 'menu') {
        fireEvent.click(screen.getByRole('button', { name: more }));
      }

      fireEvent.click(screen.getByRole(action === 'menu' ? 'menuitem' : 'button', { name: close }));
      expect(screen.queryByTestId('terminal-tabs-bar')).toBeNull();
      expect(workbenchStore.toggleTerminal).not.toHaveBeenCalled();
      expect(workbenchStore.detachTerminal).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: mobile ? 'Previous tab' : 'Editor' }));
      expect(screen.getByTestId('terminal_0')).toBeTruthy();
      expect(screen.queryByRole('menu')).toBeNull();
      act(() => workbenchStore.showTerminal.set(false));
      expect(screen.getByTestId('terminal-tabs-bar')).toBeTruthy();
    });
  });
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
