/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Request as FetchRequest } from 'node-fetch';
import { StrictMode, useLayoutEffect, type ReactNode } from 'react';
import { I18nextProvider } from 'react-i18next';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import ProjectsPage from './projects._index';
import { createI18nInstance } from '~/lib/i18n/runtime';
vi.mock('~/components/dashboard/SaaSLayout', () => ({
  AppShell: ({ children }: { children: ReactNode }) => <main>{children}</main>,
  ProjectGrid: ({ projects }: { projects: Array<{ name: string }> }) => (
    <ol>
      {projects.map(({ name }) => (
        <li key={name}>{name}</li>
      ))}
    </ol>
  ),
  ProjectPreviewMedia: () => null,
  ProjectStatusPill: () => null,
  LinkButton: () => null,
}));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.removeItem('ecode:projects-view');
  localStorage.removeItem('ecode:projects-sort');
  vi.unstubAllGlobals();
});

function controlledLoad() {
  let release!: () => void;
  let signalStarted!: () => void;

  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = new Promise<void>((resolve) => {
    signalStarted = resolve;
  });

  return {
    release,
    started,
    load: async () => {
      signalStarted();
      await pending;
    },
  };
}

async function renderProjects(
  initialEntry = '/projects?q=Alpha',
  navigationDelay = 0,
  controlledLoads: Array<ReturnType<typeof controlledLoad>> = [],
) {
  let loadCount = 0;
  vi.stubGlobal('Request', FetchRequest);

  const router = createMemoryRouter(
    [
      {
        path: '/projects',
        loader: async () => {
          const currentLoad = loadCount++;
          const controlled = controlledLoads[currentLoad - 1];

          if (controlled) {
            await controlled.load();
          } else if (currentLoad > 0 && navigationDelay) {
            await new Promise((resolve) => setTimeout(resolve, navigationDelay));
          }

          return {
            projects: [
              { id: 'alpha', name: 'Alpha', lifecycle: 'draft' },
              { id: 'zulu', name: 'Zulu', lifecycle: 'draft', updatedAtIso: '2026-05-01' },
              { id: 'éclair', name: 'Éclair', lifecycle: 'draft', updatedAtIso: '2026-05-01' },
              { id: 'bravo', name: 'Bravo', lifecycle: 'deployed', updatedAtIso: '2026-04-01' },
            ],
            failedOrganizationCount: 0,
            organizationCount: 1,
          };
        },
        Component: ProjectsPage,
        HydrateFallback: () => null,
      },
    ],
    { initialEntries: [initialEntry] },
  );
  render(
    <I18nextProvider i18n={createI18nInstance('en')}>
      <RouterProvider router={router} />
    </I18nextProvider>,
  );

  const input = (await screen.findByRole('textbox')) as HTMLInputElement;
  await act(async () => {
    expect(router.state.initialized).toBe(true);
    expect(router.state.navigation.state).toBe('idle');
  });

  return { router, input };
}

it('restores the query on same-route navigation and Back/Forward', async () => {
  const { router, input } = await renderProjects();
  expect((input as HTMLInputElement).value).toBe('Alpha');
  await act(() => router.navigate('/projects?q=Beta'));
  await waitFor(() => expect((input as HTMLInputElement).value).toBe('Beta'));
  await act(() => router.navigate(-1));
  await waitFor(() => expect((input as HTMLInputElement).value).toBe('Alpha'));
  await act(() => router.navigate(1));
  await waitFor(() => expect(input.value).toBe('Beta'));
  router.dispose();
});

it('preserves typed whitespace while debouncing its trimmed URL value', async () => {
  const { router, input } = await renderProjects('/projects?lang=fr&status=draft');
  fireEvent.change(input, { target: { value: ' Alpha ' } });
  await waitFor(() => expect(new URLSearchParams(router.state.location.search).get('q')).toBe('Alpha'));
  expect(input.value).toBe(' Alpha ');
  expect(new URLSearchParams(router.state.location.search).get('lang')).toBe('fr');
  expect(new URLSearchParams(router.state.location.search).get('status')).toBe('draft');
  router.dispose();
});

it('clears only the project search and status when no projects match', async () => {
  const { router, input } = await renderProjects('/projects?lang=fr&q=missing&status=draft');
  fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
  await waitFor(() => expect(router.state.location.search).toBe('?lang=fr'));
  await waitFor(() => expect(input.value).toBe(''));
  await waitFor(() => expect(screen.getByRole('button', { name: 'All' }).getAttribute('aria-pressed')).toBe('true'));
  router.dispose();
});

it('does not overwrite navigation with a pending typed query', async () => {
  const { router, input } = await renderProjects();
  fireEvent.change(input, { target: { value: 'unsent draft' } });
  await act(() => router.navigate('/projects?q=Gamma&status=draft'));
  await waitFor(() => expect(input.value).toBe('Gamma'));
  await act(() => new Promise((resolve) => setTimeout(resolve, 200)));
  expect(new URLSearchParams(router.state.location.search).get('q')).toBe('Gamma');
  expect(new URLSearchParams(router.state.location.search).get('status')).toBe('draft');
  router.dispose();
});

it('does not let the debounce cancel a slower navigation that clears the query', async () => {
  const { router, input } = await renderProjects('/projects?q=Alpha', 300);
  await act(() => router.navigate('/projects'));
  await waitFor(() => expect(input.value).toBe(''));
  expect(router.state.location.search).toBe('');
  await act(() => router.navigate(-1));
  await waitFor(() => expect(input.value).toBe('Alpha'));
  await act(() => router.navigate(1));
  await waitFor(() => expect(input.value).toBe(''));
  router.dispose();
});

it('keeps newer typing when an earlier debounced query finishes loading', async () => {
  const first = controlledLoad();
  const second = controlledLoad();
  const { router, input } = await renderProjects('/projects', 0, [first, second]);

  try {
    expect(input.value).toBe('');
    fireEvent.change(input, { target: { value: 'A' } });
    expect(input.value).toBe('A');
    await act(() => first.started);
    expect(router.state.navigation.state).toBe('loading');
    expect(input.value).toBe('A');
    fireEvent.change(input, { target: { value: 'AB' } });
    expect(input.value).toBe('AB');
    await act(async () => {
      first.release();
    });
    await act(() => second.started);
    expect(new URLSearchParams(router.state.location.search).get('q')).toBe('A');
    expect(router.state.navigation.state).toBe('loading');
    expect(input.value).toBe('AB');
    await act(async () => {
      second.release();
    });
    await waitFor(() => expect(new URLSearchParams(router.state.location.search).get('q')).toBe('AB'));
    expect(router.state.navigation.state).toBe('idle');
    expect(input.value).toBe('AB');
  } finally {
    first.release();
    second.release();
    router.dispose();
  }
});

it('sends the cleared search and the selected filter together before the debounce fires', async () => {
  const load = controlledLoad();
  const { router, input } = await renderProjects('/projects?lang=fr&q=missing', 0, [load]);

  try {
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Deployed' }));
    await act(() => load.started);
    expect(router.state.navigation.location?.search).toBe('?lang=fr&status=deployed');
    await act(async () => {
      load.release();
    });
    expect(input.value).toBe('');
    expect(router.state.location.search).toBe('?lang=fr&status=deployed');
  } finally {
    load.release();
    router.dispose();
  }
});

it('keeps a pending draft when switching the local status filter', async () => {
  const { router, input } = await renderProjects('/projects', 300);
  fireEvent.change(input, { target: { value: 'Alpha ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Draft' }));
  await waitFor(() => expect(new URLSearchParams(router.state.location.search).get('q')).toBe('Alpha'), {
    timeout: 2000,
  });
  expect(input.value).toBe('Alpha ');
  expect(new URLSearchParams(router.state.location.search).get('status')).toBe('draft');
  router.dispose();
});

it('clears an uncommitted draft when a link navigates to the current unfiltered URL', async () => {
  const { router, input } = await renderProjects('/projects', 300);
  fireEvent.change(input, { target: { value: 'pending draft' } });

  let completed: Promise<void>;

  // Flush the pending navigation render before waiting for its deferred loader.
  await act(async () => {
    completed = router.navigate('/projects');
  });
  await act(() => completed!);
  await waitFor(() => expect(input.value).toBe(''));
  router.dispose();
});

it('distinguishes an explicit PUSH from a pending local write to the same query', async () => {
  const { router, input } = await renderProjects('/projects', 300);
  fireEvent.change(input, { target: { value: 'A' } });
  await waitFor(() => expect(router.state.navigation.state).toBe('loading'));
  fireEvent.change(input, { target: { value: 'AB' } });

  let completed: Promise<void>;

  await act(async () => {
    completed = router.navigate('/projects?q=A');
  });
  await act(() => completed!);
  await waitFor(() => expect(input.value).toBe('A'));
  expect(new URLSearchParams(router.state.location.search).get('q')).toBe('A');
  router.dispose();
});

it.each([false, true])('preserves input before initial passive effects (StrictMode=%s)', async (strict) => {
  vi.stubGlobal('Request', FetchRequest);

  const data = { projects: [], failedOrganizationCount: 0, organizationCount: 1 };
  const load = controlledLoad();

  let committedInput: HTMLInputElement | undefined;

  function EarlyInput() {
    useLayoutEffect(() => {
      committedInput = screen.getByRole('textbox') as HTMLInputElement;
      fireEvent.change(committedInput, { target: { value: 'A' } });
    }, []);
    return <ProjectsPage />;
  }

  const router = createMemoryRouter(
    [
      {
        id: 'projects',
        path: '/projects',
        loader: async () => {
          await load.load();
          return data;
        },
        Component: EarlyInput,
      },
    ],
    { initialEntries: ['/projects'], hydrationData: { loaderData: { projects: data } } },
  );
  const tree = (
    <I18nextProvider i18n={createI18nInstance('en')}>
      <RouterProvider router={router} />
    </I18nextProvider>
  );

  try {
    render(strict ? <StrictMode>{tree}</StrictMode> : tree);
    expect(screen.getByRole('textbox')).toBe(committedInput);
    expect(committedInput?.value).toBe('A');
    await act(() => load.started);
    expect(router.state.navigation.state).toBe('loading');
    expect(committedInput?.value).toBe('A');
    await act(async () => {
      load.release();
    });
    await waitFor(() => expect(new URLSearchParams(router.state.location.search).get('q')).toBe('A'));
    expect(committedInput?.value).toBe('A');
  } finally {
    load.release();
    router.dispose();
  }
});

it('sorts by last update with alphabetical ties and keeps name order across filter changes', async () => {
  const { router, input } = await renderProjects('/projects?lang=en');
  const names = () => screen.getAllByRole('listitem').map((item) => item.textContent);
  const sort = screen.getByRole('combobox', { name: 'Sort by' });

  expect(names()).toEqual(['Éclair', 'Zulu', 'Bravo', 'Alpha']);
  fireEvent.change(sort, { target: { value: 'name' } });
  expect(names()).toEqual(['Alpha', 'Bravo', 'Éclair', 'Zulu']);
  fireEvent.click(screen.getByRole('button', { name: 'Draft' }));
  await waitFor(() => expect(names()).toEqual(['Alpha', 'Éclair', 'Zulu']));
  fireEvent.change(input, { target: { value: 'missing' } });
  fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
  await waitFor(() => expect(names()).toEqual(['Alpha', 'Bravo', 'Éclair', 'Zulu']));
  expect(new URLSearchParams(router.state.location.search).get('lang')).toBe('en');
  router.dispose();
});

it('restores explicit view and sort choices across remounts without changing the URL filters', async () => {
  const url = '/projects?q=Alpha&status=draft';
  const first = await renderProjects(url);
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'name' } });
  fireEvent.click(screen.getByRole('button', { name: 'List view' }));
  first.router.dispose();
  cleanup();

  const { router, input } = await renderProjects(url);
  expect(screen.getByRole('combobox')).toHaveProperty('value', 'name');
  expect(screen.getByRole('button', { name: 'List view' }).getAttribute('aria-pressed')).toBe('true');
  expect(input.value).toBe('Alpha');
  expect(router.state.location.search).toBe('?q=Alpha&status=draft');
  fireEvent.click(screen.getByRole('button', { name: 'Grid view' }));
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'recent' } });
  expect(localStorage.getItem('ecode:projects-view')).toBe('grid');
  expect(localStorage.getItem('ecode:projects-sort')).toBe('recent');
  router.dispose();
});

it('ignores unknown preferences without rewriting them and stays interactive when storage is blocked', async () => {
  localStorage.setItem('ecode:projects-view', 'unknown');
  localStorage.setItem('ecode:projects-sort', 'unknown');

  const { router } = await renderProjects();
  expect(localStorage.getItem('ecode:projects-view')).toBe('unknown');
  expect(localStorage.getItem('ecode:projects-sort')).toBe('unknown');
  expect(screen.getByRole('combobox')).toHaveProperty('value', 'recent');
  expect(screen.getByRole('button', { name: 'Grid view' }).getAttribute('aria-pressed')).toBe('true');
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('Blocked', 'SecurityError');
  });
  fireEvent.click(screen.getByRole('button', { name: 'List view' }));
  expect(screen.getByRole('button', { name: 'List view' }).getAttribute('aria-pressed')).toBe('true');
  router.dispose();
});
