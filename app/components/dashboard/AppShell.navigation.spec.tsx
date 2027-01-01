/** @vitest-environment jsdom */
import { act, cleanup, render, screen } from '@testing-library/react';
import { Request as FetchRequest } from 'node-fetch';
import { I18nextProvider } from 'react-i18next';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { AppShell } from './SaaSLayout';
import { createI18nInstance } from '~/lib/i18n/runtime';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each([
  ['fr', '/projects', 'Projets'],
  ['fr', '/recent-projects', 'Projets récents'],
  ['en', '/projects', 'Projects'],
  ['en', '/recent-projects', 'Recent projects'],
] as const)('localizes the %s loading title for %s from the dashboard', async (language, path, title) => {
  vi.stubGlobal('Request', FetchRequest);
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));

  const router = createMemoryRouter(
    [
      {
        path: '/dashboard',
        element: (
          <AppShell title="Dashboard" description="Overview" hideTopBar>
            <div />
          </AppShell>
        ),
      },
      {
        path,
        loader: ({ request }) =>
          new Promise<void>((resolve) => request.signal.addEventListener('abort', () => resolve(), { once: true })),
        element: <div />,
      },
    ],
    { initialEntries: ['/dashboard'] },
  );

  try {
    render(
      <I18nextProvider i18n={createI18nInstance(language)}>
        <RouterProvider router={router} />
      </I18nextProvider>,
    );
    await act(async () => {
      void router.navigate(path);
    });
    expect(screen.getByTestId('user-area-navigation-skeleton')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(title);
  } finally {
    router.dispose();
  }
});
