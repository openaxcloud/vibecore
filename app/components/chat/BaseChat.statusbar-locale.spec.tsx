/** @vitest-environment jsdom */
import { cleanup, render } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterAll, afterEach, expect, it, vi } from 'vitest';
import { PendingComposerShell } from './PendingComposerShell';
import { createI18nInstance } from '~/lib/i18n/runtime';

// The settings store schedules a fetch during import, before the first render.
vi.hoisted(() => {
  vi.stubGlobal('fetch', async () => Response.json({ providers: [], conversations: [] }));
});

afterAll(() => {
  vi.unstubAllGlobals();
});

afterEach(() => {
  cleanup();
  localStorage.clear();
});

it.each([
  ['fr', 'Retrait : 2 espaces'],
  ['en', 'Spaces: 2'],
] as const)('keeps the fallback branch literal and localizes indentation in %s', (language, indentation) => {
  const path = '/projects/p/ide';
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

  const router = createMemoryRouter(
    [{ path: '*', element: <PendingComposerShell projectId="p" projectIdeMode chatStarted /> }],
    { initialEntries: [path] },
  );
  const view = render(
    <I18nextProvider i18n={createI18nInstance(language)}>
      <RouterProvider router={router} />
    </I18nextProvider>,
  );

  const bar = view.container.querySelector('.bolt-project-statusbar')!;
  const branch = bar.querySelector('.i-ph\\:git-branch')!.closest('button')!;
  expect(branch.querySelector('strong')?.textContent).toBe('main');
  expect(branch.title).toContain('main');
  expect(branch.getAttribute('aria-label')).toContain('main');
  expect(bar.querySelector('.bolt-project-statusbar-secondary')?.textContent).toContain(indentation);
});
