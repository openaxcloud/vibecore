/** @vitest-environment jsdom */
import { cleanup, fireEvent, render } from '@testing-library/react';
import { StrictMode, useState } from 'react';
import { afterEach, expect, it } from 'vitest';
import { MobileOverlayFocusProvider, useMobileOverlayFocus, useMobileTabSearchQuery } from './MobileOverlayFocus';

afterEach(cleanup);

function Shell({ openInitially = false, mobile = true, more = false }) {
  const [open, setOpen] = useState(openInitially);
  const [query, setQuery] = useMobileTabSearchQuery();
  const { rootRef, rememberOpener, restoreOpener } = useMobileOverlayFocus(mobile, mobile);

  return (
    <div ref={rootRef}>
      <button onClick={() => rememberOpener(document.body)}>Capture body</button>
      <button onClick={restoreOpener}>Restore</button>
      {mobile && (
        <>
          <nav data-testid="mobile-bottom-navigation">
            <button
              data-testid={more ? 'button-more-tabs' : 'button-tab-switcher'}
              onClick={(event) => {
                rememberOpener(event.currentTarget);
                event.currentTarget.blur();
                setOpen(true);
              }}
            >
              Tabs
            </button>
          </nav>
          {open && (
            <section
              data-testid="mobile-tab-switcher"
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  setOpen(false);
                  setQuery('');
                  restoreOpener();
                }
              }}
            >
              <input
                data-testid="input-search-tabs"
                aria-label="Search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </section>
          )}
        </>
      )}
    </div>
  );
}

function tree(
  instance: string,
  open = false,
  project = 'p',
  workspace = 'w',
  windowId = 'main',
  mobile = true,
  more = false,
) {
  return (
    <StrictMode>
      <MobileOverlayFocusProvider projectId={project} workspaceId={workspace} windowId={windowId}>
        <button>Outside</button>
        <Shell key={instance} openInitially={open} mobile={mobile} more={more} />
      </MobileOverlayFocusProvider>
    </StrictMode>
  );
}

it.each([false, true])('restores a live search and its actual opener after replacement (more=%s)', (more) => {
  const view = render(tree('shell', false, 'p', 'w', 'main', true, more));
  fireEvent.click(view.getByText('Tabs'));
  view.getByLabelText('Search').focus();

  const old = view.getByLabelText('Search');
  view.rerender(tree('chat', true, 'p', 'w', 'main', true, more));
  expect(old.isConnected).toBe(false);
  expect(document.activeElement).toBe(view.getByLabelText('Search'));
  fireEvent.keyDown(view.getByLabelText('Search'), { key: 'Escape' });
  expect(view.queryByLabelText('Search')).toBeNull();
  expect(document.activeElement).toBe(view.getByText('Tabs'));
});

it('keeps focus on the new trigger when Escape precedes replacement, only once', () => {
  const view = render(tree('shell'));
  fireEvent.click(view.getByText('Tabs'));
  view.getByLabelText('Search').focus();
  fireEvent.keyDown(view.getByLabelText('Search'), { key: 'Escape' });

  const old = view.getByText('Tabs');
  view.rerender(tree('chat'));
  expect(old.isConnected).toBe(false);
  expect(document.activeElement).toBe(view.getByText('Tabs'));
  view.getByText('Outside').focus();
  view.rerender(tree('chat'));
  expect(document.activeElement).toBe(view.getByText('Outside'));
});

it('preserves focus outside the replaced shell', () => {
  const view = render(tree('shell'));
  fireEvent.click(view.getByText('Tabs'));
  view.getByLabelText('Search').focus();
  view.getByText('Outside').focus();
  view.rerender(tree('chat', true));
  expect(document.activeElement).toBe(view.getByText('Outside'));
});

it('forgets the previous opener when a later opening has no eligible focused control', () => {
  const view = render(tree('shell'));
  fireEvent.click(view.getByText('Tabs'));
  view.getByLabelText('Search').focus();
  fireEvent.keyDown(view.getByLabelText('Search'), { key: 'Escape' });
  expect(document.activeElement).toBe(view.getByText('Tabs'));
  view.getByText('Tabs').blur();
  fireEvent.click(view.getByText('Capture body'));
  fireEvent.click(view.getByText('Restore'));
  expect(document.activeElement).toBe(document.body);
});

it.each(['project', 'workspace', 'window'])('does not revive focus across %s scope', (scope) => {
  const view = render(tree('shell'));
  view.getByText('Tabs').focus();
  view.rerender(
    tree(
      'chat',
      false,
      scope === 'project' ? 'p2' : 'p',
      scope === 'workspace' ? 'w2' : 'w',
      scope === 'window' ? 'two' : 'main',
    ),
  );
  expect(document.activeElement).toBe(document.body);
  view.rerender(tree('returned'));
  expect(document.activeElement).toBe(document.body);
});

it('drops pending focus on desktop and does not steal it on return to mobile', () => {
  const width = window.innerWidth;
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });

  try {
    const view = render(tree('shell'));
    view.getByText('Tabs').focus();
    view.rerender(tree('chat', false, 'p', 'w', 'main', false));
    view.rerender(tree('chat'));
    expect(document.activeElement).toBe(document.body);
  } finally {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  }
});

it('retains tab search across shell replacement and clears it on explicit Escape', () => {
  const view = render(tree('shell'));
  fireEvent.click(view.getByText('Tabs'));
  fireEvent.change(view.getByLabelText('Search'), { target: { value: 'Webview' } });
  view.getByLabelText('Search').focus();

  const old = view.getByLabelText('Search');
  view.rerender(tree('chat', true));
  expect(old.isConnected).toBe(false);
  expect((view.getByLabelText('Search') as HTMLInputElement).value).toBe('Webview');
  expect(document.activeElement).toBe(view.getByLabelText('Search'));
  fireEvent.keyDown(view.getByLabelText('Search'), { key: 'Escape' });
  fireEvent.click(view.getByText('Tabs'));
  expect((view.getByLabelText('Search') as HTMLInputElement).value).toBe('');
});

it.each(['project', 'workspace', 'window'])('does not retain tab search across %s scope', (scope) => {
  const view = render(tree('shell', true));
  fireEvent.change(view.getByLabelText('Search'), { target: { value: 'Webview' } });
  view.rerender(
    tree(
      'chat',
      true,
      scope === 'project' ? 'p2' : 'p',
      scope === 'workspace' ? 'w2' : 'w',
      scope === 'window' ? 'two' : 'main',
    ),
  );
  expect((view.getByLabelText('Search') as HTMLInputElement).value).toBe('');
  view.rerender(tree('returned', true));
  expect((view.getByLabelText('Search') as HTMLInputElement).value).toBe('');
});

function ServiceShell({ panel }: { panel: string }) {
  const { rootRef } = useMobileOverlayFocus(true, true);

  return (
    <div ref={rootRef}>
      <div className="bolt-workbench-mobile-service">
        <div data-testid="ide-service-panel" data-panel={panel} tabIndex={-1}>
          <button data-testid="settings-export">Export</button>
        </div>
      </div>
    </div>
  );
}

it.each(['ide-service-panel', 'settings-export'])('keeps %s only on the same project and service', (id) => {
  const original = window.location.href;

  const service = (key: string, project: string, panel: string) => (
    <MobileOverlayFocusProvider projectId={project} windowId="main">
      <ServiceShell key={key} panel={panel} />
    </MobileOverlayFocusProvider>
  );

  try {
    window.history.replaceState(null, '', '?panel=settings');

    const view = render(service('pending', 'p', 'settings'));
    view.getByTestId(id).focus();
    view.rerender(service('ready', 'p', 'settings'));
    expect(document.activeElement).toBe(view.getByTestId(id));
    view.rerender(service('ready', 'q', 'settings'));
    expect(document.activeElement).toBe(document.body);
    view.getByTestId(id).focus();
    window.history.replaceState(null, '', '?panel=logs');
    view.rerender(service('next', 'q', 'logs'));
    expect(document.activeElement).toBe(document.body);
    window.history.replaceState(null, '', '?panel=settings');
    view.rerender(service('later', 'q', 'settings'));
    expect(document.activeElement).toBe(document.body);
  } finally {
    window.history.replaceState(null, '', original);
  }
});

it('returns to the tab switcher when closing the last overflow tab removes the counter', () => {
  const view = render(tree('chat', false, 'p', 'w', 'main', true, true));
  fireEvent.click(view.getByTestId('button-more-tabs'));
  view.getByLabelText('Search').focus();
  view.rerender(tree('chat'));
  fireEvent.keyDown(view.getByLabelText('Search'), { key: 'Escape' });
  expect(document.activeElement).toBe(view.getByTestId('button-tab-switcher'));
});
