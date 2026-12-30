/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { GitTab } from './GitTab';
import { createI18nInstance } from '~/lib/i18n/runtime';

const workspace = vi.hoisted(() => ({ currentWorkspaceId: 'w1' }));
vi.mock('~/lib/runtime/CurrentWorkspaceContext', () => ({ useCurrentWorkspace: () => workspace }));
beforeEach(() => {
  workspace.currentWorkspaceId = 'w1';
});
vi.mock('~/lib/stores/workbench', () => ({ workbenchStore: { files: { get: () => ({}), listen: () => vi.fn() } } }));
vi.mock('~/components/git/GitDiffView', () => ({ GitDiffView: () => null }));
vi.mock('~/components/git/GitMergeEditor', () => ({ GitMergeEditor: () => null }));
vi.mock('~/lib/chat/use-connector-popup', () => ({
  useConnectorPopup: () => ({ state: { phase: 'idle' }, launch: vi.fn(), reset: vi.fn() }),
}));
vi.mock('react-toastify', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const i18n = createI18nInstance('en');

function panel(id: string, locale = i18n) {
  return (
    <I18nextProvider i18n={locale}>
      <GitTab projectId={id} />
    </I18nextProvider>
  );
}

function envelope(id: string) {
  return {
    status: 'ok',
    project: { id, gitRepositoryUrl: `https://example.invalid/${id}.git`, gitDefaultBranch: `branch-${id}` },
    data: {
      activeWorkspaceId: 'w1',
      status: { branch: `branch-${id}`, fileStatuses: [] },
      branches: [`branch-${id}`],
      commits: [{ sha: id, shortSha: id, message: `Commit ${id}` }],
    },
  };
}

it('does not reload an old project when its settings save completes after navigation', async () => {
  let finish!: (r: Response) => void;

  const mutation = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input, init) => {
      const url = String(input);

      if (init?.method === 'POST') {
        return mutation;
      }

      if (url.includes('/ide-panel/git')) {
        return Response.json(envelope(url.includes('/A/') ? 'A' : 'B'));
      }

      if (url.includes('/files/.gitignore')) {
        return new Response('');
      }

      return Response.json({ connections: [], data: { terminalState: { sshConnections: [] } } });
    }),
  );

  const view = render(panel('A'));
  await screen.findByText('Commit A');
  fireEvent.click(screen.getByTestId('git-settings-toggle'));
  fireEvent.submit(screen.getByRole('textbox', { name: 'Remote origin URL' }).closest('form')!);
  view.rerender(panel('B'));
  await screen.findByText('Commit B');

  const requestsBeforeCompletion = vi.mocked(fetch).mock.calls.length;
  await act(async () => finish(Response.json({ status: 'ok' })));
  expect(screen.queryByText('Commit A')).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(requestsBeforeCompletion);
  expect(screen.getByText('Commit B')).toBeTruthy();
});

for (const intent of ['configure-remote', 'remove-remote']) {
  it(`ignores ${intent} completion after changing workspace within the same project`, async () => {
    let finish!: (r: Response) => void;

    const mutation = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input, init) => {
        const url = String(input);

        if (init?.method === 'POST') {
          return mutation;
        }

        if (url.includes('/ide-panel/git')) {
          const workspaceId = new URL(url, 'https://example.invalid').searchParams.get('workspaceId')!;
          const payload = envelope('A');
          payload.data.activeWorkspaceId = workspaceId;
          payload.data.commits[0].message = `Commit ${workspaceId}`;

          return Response.json(payload);
        }

        if (url.includes('/files/.gitignore')) {
          return new Response('');
        }

        return Response.json({ connections: [], data: { terminalState: { sshConnections: [] } } });
      }),
    );

    const view = render(panel('A'));
    await screen.findByText('Commit w1');
    fireEvent.click(screen.getByTestId('git-settings-toggle'));

    if (intent === 'configure-remote') {
      fireEvent.submit(screen.getByRole('textbox', { name: 'Remote origin URL' }).closest('form')!);
    } else {
      fireEvent.click(screen.getByTestId('git-remote-remove'));
    }

    workspace.currentWorkspaceId = 'w2';
    view.rerender(panel('A'));
    await screen.findByText('Commit w2');

    const count = vi.mocked(fetch).mock.calls.length;
    await act(async () => finish(Response.json({ status: 'ok' })));
    expect(screen.queryByText('Commit w1')).toBeNull();
    expect(screen.getByText('Commit w2')).toBeTruthy();
    expect(fetch).toHaveBeenCalledTimes(count);
    fireEvent.submit(view.container.querySelector('input[value="create-branch"]')!.closest('form')!);

    const latest = vi
      .mocked(fetch)
      .mock.calls.filter(([, init]) => init?.method === 'POST')
      .at(-1)!;
    expect(String(latest[0])).toBe('/api/projects/A/ide-panel/git');
    expect((latest[1]!.body as FormData).get('workspaceId')).toBe('w2');
  });
}
it('keeps reopened settings independent from a save started before Close', async () => {
  const pending: Array<(r: Response) => void> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input, init) => {
      const url = String(input);

      if (init?.method === 'POST') {
        return new Promise<Response>((resolve) => pending.push(resolve));
      }

      if (url.includes('/ide-panel/git')) {
        return Response.json(envelope('A'));
      }

      if (url.includes('/files/.gitignore')) {
        return new Response('');
      }

      return Response.json({ connections: [], data: { terminalState: { sshConnections: [] } } });
    }),
  );
  render(panel('A'));
  await screen.findByText('Commit A');
  fireEvent.click(screen.getByTestId('git-settings-toggle'));
  fireEvent.submit(screen.getByRole('textbox', { name: 'Remote origin URL' }).closest('form')!);
  fireEvent.click(screen.getByTestId('git-settings-toggle'));
  fireEvent.click(screen.getByTestId('git-settings-toggle'));
  fireEvent.submit(screen.getByRole('textbox', { name: 'Remote origin URL' }).closest('form')!);

  const count = vi.mocked(fetch).mock.calls.length;
  await act(async () => pending[0](Response.json({ status: 'ok' })));
  expect(fetch).toHaveBeenCalledTimes(count);
  expect(screen.getByRole('button', { name: 'Saving…' })).toHaveProperty('disabled', true);
  await act(async () => pending[1](Response.json({ status: 'ok' })));
  expect(screen.getByRole('button', { name: 'Update' })).toHaveProperty('disabled', false);
});

it('keeps sync unconfirmed when the panel acknowledgement is missing', async () => {
  let sent = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input, init) => {
      if (init?.method === 'POST') {
        sent++;
        return new Response(null, { status: 204 });
      }

      return Response.json(String(input).includes('/ide-panel/git') ? envelope('A') : {});
    }),
  );
  render(panel('A'));
  await screen.findByText('Commit A');
  fireEvent.submit(screen.getByTestId('git-sync-changes').closest('form')!);
  expect(await screen.findByText('Result unconfirmed')).toBeTruthy();
  expect(sent).toBe(1);
});

it.each([
  ['en', /Fetch the remote branch/],
  ['fr', /Récupérez la branche distante/],
] as const)('explains a rejected push once in %s without retrying', async (language, recovery) => {
  let sent = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input, init) => {
      if (init?.method === 'POST') {
        sent++;

        return Response.json({ code: 'GIT_PUSH_NON_FAST_FORWARD' }, { status: 409 });
      }

      return Response.json(String(input).includes('/ide-panel/git') ? envelope('A') : {});
    }),
  );
  render(panel('A', createI18nInstance(language)));
  await screen.findByText('Commit A');
  fireEvent.submit(screen.getByTestId('git-sync-changes').closest('form')!);
  expect(await screen.findByText(recovery)).toBeTruthy();
  expect(sent).toBe(1);
});

it.each([
  ['en', /authorized Git client/],
  ['fr', /client Git autorisé/],
] as const)('disables private pull and sync but keeps push available in %s', async (language, recovery) => {
  const project = envelope('A');
  Object.assign(project.project, { sourceType: 'github-private' });
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json(project)),
  );
  render(panel('A', createI18nInstance(language)));
  await screen.findByText('Commit A');

  const sync = screen.getByTestId('git-sync-changes');
  expect(sync).toHaveProperty('disabled', true);
  expect(screen.getByText(recovery)).toBeTruthy();
  expect(screen.getByTestId('git-fetch').textContent).toMatch(/Refresh git status|Actualiser le statut Git/);

  const action = (intent: string) =>
    document
      .querySelector('input[value="' + intent + '"]')
      ?.closest('form')
      ?.querySelector('button');
  expect(action('pull')).toHaveProperty('disabled', true);
  expect(action('push')).toHaveProperty('disabled', false);
  fireEvent.click(screen.getByTestId('git-ahead-behind-badge'));
  expect(await screen.findByTestId('git-badge-pull')).toHaveProperty('disabled', true);
  expect(screen.getByTestId('git-badge-push')).toHaveProperty('disabled', false);
  expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0);
});
