/** @vitest-environment jsdom */
import { createRequire } from 'node:module';
import { URLSearchParams as NodeParams } from 'node:url';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { I18nextProvider } from 'react-i18next';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import ProjectsPage, { loader } from './projects._index';
import { action } from './api.projects.$projectId.project-action';
import { createI18nInstance } from '~/lib/i18n/runtime';

const { apiRequest, error } = vi.hoisted(() => ({ apiRequest: vi.fn(), error: vi.fn() }));
vi.mock('~/lib/enterprise-api.server', async (original) => ({
  ...(await original<typeof import('~/lib/enterprise-api.server')>()),
  apiRequest,
}));
vi.mock('react-toastify', () => ({ toast: { error } }));
vi.mock('~/components/dashboard/SaaSLayout', async (original) => ({
  ...(await original<typeof import('~/components/dashboard/SaaSLayout')>()),
  AppShell: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

for (const language of ['fr', 'en'] as const) {
  const french = language === 'fr';
  const prefix = french ? 'Actions du projet ' : 'Project actions for ';
  for (const view of ['grid', 'list']) {
    it.each([false, true])(`${language} ${view} unavailable=%s`, async (unavailable) => {
      const { transferableAbortController } = createRequire(import.meta.url)('node:util') as typeof import('node:util');
      vi.stubGlobal('AbortController', transferableAbortController().constructor);
      vi.stubGlobal('URLSearchParams', NodeParams);
      const network = vi.fn(() => {
        throw Error('No network');
      });
      vi.stubGlobal('fetch', network);
      localStorage.setItem('ecode:projects-view', view);
      let name = 'Orbite';
      const writes: RequestInit[] = [];
      apiRequest.mockImplementation(async (_: Request, path: string, init: RequestInit) => {
        if (path === '/orgs') return { organizations: [{ id: 'fixture' }] };
        if (path === '/orgs/fixture/projects?includeArchived=1') {
          return {
            projects: [
              { id: 'fake-a', name },
              { id: 'fake-b', name: 'Sillage' },
            ],
          };
        }
        if (path === '/projects/fake-a/settings') {
          writes.push(init);
          if (unavailable) throw new Response(null, { status: 503 });
          name = JSON.parse(String(init.body)).name;
          return {};
        }
        throw Error(path);
      });
      function mount() {
        const router = createMemoryRouter(
          [
            { path: '/projects', Component: ProjectsPage, loader, HydrateFallback: () => null },
            { path: '/api/projects/:projectId/project-action', action },
          ],
          { initialEntries: ['/projects'] },
        );
        const ui = render(
          <I18nextProvider i18n={createI18nInstance(language)}>
            <RouterProvider router={router} />
          </I18nextProvider>,
        );
        return {
          router,
          close: () => {
            ui.unmount();
            router.dispose();
          },
        };
      }
      const first = mount();
      if (view === 'list') await screen.findByText('Orbite', { selector: 'h3[title]' });
      const trigger = await screen.findByRole('button', { name: prefix + 'Orbite' });
      expect(Boolean(screen.queryByTestId('project-grid'))).toBe(view === 'grid');
      trigger.focus();
      fireEvent.keyDown(trigger, { key: 'Enter' });
      fireEvent.click(await screen.findByText(french ? 'Renommer' : 'Rename', { exact: true }));
      const input = (await screen.findByRole('textbox', {
        name: french ? 'Renommer le projet Orbite' : 'Rename project Orbite',
      })) as HTMLInputElement;
      expect(input.value).toBe('Orbite');
      fireEvent.change(input, { target: { value: 'Aurore' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      await waitFor(() => expect(writes).toHaveLength(1));
      expect(writes[0]).toMatchObject({ method: 'PATCH', body: JSON.stringify({ name: 'Aurore' }) });
      if (unavailable) {
        await waitFor(() =>
          expect(error).toHaveBeenCalledWith(
            french ? 'Impossible de renommer le projet. Réessayez.' : 'The project could not be renamed. Try again.',
          ),
        );
        expect(input.isConnected && !input.disabled && input.value === 'Aurore').toBe(true);
        expect(name).toBe('Orbite');
      } else {
        await screen.findByTitle('Aurore');
        expect(screen.queryByTitle('Orbite')).toBeNull();
        expect(screen.getByTitle('Sillage')).toBeTruthy();
        expect(error).not.toHaveBeenCalled();
        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Aurore' } });
        await waitFor(() => expect(first.router.state.location.search).toBe('?q=Aurore'));
        expect(screen.queryByTitle('Sillage')).toBeNull();
        expect(screen.getByTitle('Aurore')).toBeTruthy();
      }
      first.close();
      const second = mount();
      if (view === 'list') await screen.findByText(name, { selector: 'h3[title]' });
      await screen.findByRole('button', { name: prefix + (unavailable ? 'Orbite' : 'Aurore') });
      expect(screen.getByTitle('Sillage')).toBeTruthy();
      expect(writes).toHaveLength(1);
      expect(network).not.toHaveBeenCalled();
      second.close();
    });
  }
}
