/** @vitest-environment jsdom */
import { createRequire } from 'node:module';
import { URLSearchParams as NodeURLSearchParams } from 'node:url';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { createMemoryRouter, RouterProvider, useLoaderData } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { ProjectGrid } from './SaaSLayout';
import { toProjectCards } from '~/lib/dashboard-projects';
import { createI18nInstance } from '~/lib/i18n/runtime';
import { action } from '~/routes/api.projects.$projectId.project-action';

const patch = vi.hoisted(() => vi.fn());
vi.mock('~/lib/enterprise-api.server', async (original) => ({
  ...(await original<typeof import('~/lib/enterprise-api.server')>()),
  apiRequest: patch,
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('revalidates a single dashboard card and preserves its canonical link after inline rename', async () => {
  const { transferableAbortController } = createRequire(import.meta.url)('node:util') as typeof import('node:util');
  vi.stubGlobal('AbortController', transferableAbortController().constructor);
  vi.stubGlobal('URLSearchParams', NodeURLSearchParams);

  const initial = 'Atlas Local';
  const renamed = 'Atlas Revised';
  const project = { id: 'atlas-id', name: initial, slug: 'atlas-local' };
  const loader = () => toProjectCards([project], { slug: 'dashboard-sandbox' });

  patch.mockImplementationOnce(async (_request: Request, _path: string, options: RequestInit) => {
    project.name = JSON.parse(String(options.body)).name;
    return { project };
  });

  const router = createMemoryRouter([
    {
      path: '/',
      loader,
      HydrateFallback: () => null,
      Component: () => <ProjectGrid projects={useLoaderData<typeof loader>()} />,
    },
    { path: '/api/projects/:projectId/project-action', action },
    { path: '/@dashboard-sandbox/atlas-local', element: <p>Atlas destination</p> },
  ]);

  try {
    render(
      <I18nextProvider i18n={createI18nInstance('en')}>
        <RouterProvider router={router} />
      </I18nextProvider>,
    );
    expect(await screen.findAllByTitle(initial)).toHaveLength(1);

    const link = () => screen.getByRole('link');
    expect(link().getAttribute('href')).toBe('/@dashboard-sandbox/atlas-local');

    const trigger = screen.getByRole('button', { name: 'Project actions for Atlas Local' });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'Enter' });
    fireEvent.click(await screen.findByText('Rename'));

    const input = await screen.findByRole('textbox');
    fireEvent.change(input, { target: { value: renamed } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(await screen.findAllByTitle(renamed)).toHaveLength(1);
    expect(screen.queryByTitle(initial)).toBeNull();
    expect(patch).toHaveBeenCalledTimes(1);
    expect(patch).toHaveBeenCalledWith(expect.anything(), '/projects/atlas-id/settings', {
      method: 'PATCH',
      body: JSON.stringify({ name: renamed }),
    });
    fireEvent.click(link());
    await screen.findByText('Atlas destination');
  } finally {
    router.dispose();
  }
});
