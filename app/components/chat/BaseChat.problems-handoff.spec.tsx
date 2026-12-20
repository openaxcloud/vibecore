/** @vitest-environment jsdom */
import { cleanup, fireEvent, render } from '@testing-library/react';
import { createContext, useContext } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PendingComposerShell } from './PendingComposerShell';
import { TerminalInteractionHandoffProvider } from '~/components/workbench/terminal/TerminalInteractionHandoff';

import { workbenchStore } from '~/lib/stores/workbench';

const scope = { projectId: 'p', workspaceId: 'workspace', windowId: 'main', instance: 'pending' };
const ShellContext = createContext(scope);
const path = '/projects/p/ide?panel=editor';

function Route() {
  const { instance, projectId, workspaceId, windowId } = useContext(ShellContext);
  return (
    <TerminalInteractionHandoffProvider projectId={projectId} workspaceId={workspaceId} windowId={windowId}>
      <PendingComposerShell key={instance} projectId={projectId} projectIdeMode chatStarted />
    </TerminalInteractionHandoffProvider>
  );
}

beforeEach(() => {
  window.history.replaceState({}, '', path);
  vi.stubGlobal('innerWidth', 1440);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
  }));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
  vi.stubGlobal('fetch', async () => Response.json({}));
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

function openProblems(quotaWarning?: string) {
  const router = createMemoryRouter([{ path: '*', Component: Route }], { initialEntries: [path] });

  const tree = (value: typeof scope) => (
    <ShellContext.Provider value={value}>
      <RouterProvider router={router} />
    </ShellContext.Provider>
  );

  const view = render(tree(scope));
  const drawer = () => view.container.querySelector('.bolt-project-bottom-terminal');
  const problems = () => drawer()?.querySelector('.bolt-project-problems-panel');

  const trigger = quotaWarning
    ? view.getByRole('button', { name: quotaWarning, exact: true })
    : view.container.querySelector<HTMLButtonElement>(
        '.bolt-project-statusbar-pill:has(.bolt-project-statusbar-warning-count)',
      )!;
  fireEvent.click(trigger);
  expect(problems()).toBeTruthy();

  function replace(change: Partial<typeof scope> = {}) {
    view.rerender(tree({ ...scope, ...change, instance: 'restored' }));
    expect(trigger.isConnected).toBe(false);
  }

  return { drawer, problems, replace };
}

it('keeps Problems in the open drawer when the IDE shell is replaced', () => {
  const { problems, replace } = openProblems();
  replace();
  expect(problems()).toBeTruthy();
});

it('opens the diagnostic for a quota rejection from the workspace status button', () => {
  const warning = 'Workspace quota reached for this test project';
  const previous = workbenchStore.quotaWarning.get();
  workbenchStore.quotaWarning.set(warning);

  try {
    const { problems } = openProblems(warning);
    expect(problems()?.textContent).toContain(warning);
  } finally {
    cleanup();
    workbenchStore.quotaWarning.set(previous);
  }
});

it('keeps the drawer closed after explicit dismissal', () => {
  const { drawer, replace } = openProblems();
  fireEvent.click(drawer()!.querySelector<HTMLButtonElement>('.bolt-project-bottom-terminal-meta button:last-child')!);
  expect(drawer()).toBeNull();
  replace();
  expect(drawer()).toBeNull();
});

it('keeps a later explicit Terminal selection', () => {
  const { drawer, problems, replace } = openProblems();
  const terminal = () => drawer()!.querySelector<HTMLButtonElement>('.bolt-project-bottom-terminal-tabs-left button')!;
  fireEvent.click(terminal());
  expect(terminal().getAttribute('aria-current')).toBe('page');
  replace();
  expect(terminal().getAttribute('aria-current')).toBe('page');
  expect(problems()).toBeNull();
});

it.each(['projectId', 'workspaceId', 'windowId'] as const)('starts with Terminal when %s changes', (field) => {
  const { drawer, problems, replace } = openProblems();
  replace({ [field]: 'other' });
  expect(drawer()!.querySelector('[aria-current="page"] .i-ph\\:terminal-window')).toBeTruthy();
  expect(problems()).toBeNull();
});
