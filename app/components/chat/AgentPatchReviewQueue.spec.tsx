/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentPatchReviewQueue } from './AgentPatchReviewQueue';
import { scheduleAppliedFilesToast } from './schedule-applied-files-toast';
import { createI18nInstance } from '~/lib/i18n/runtime';
import { workbenchStore, type AgentPatchProposal } from '~/lib/stores/workbench';
import { buildReviewableDiffHunks } from '~/utils/diff';

vi.mock('./schedule-applied-files-toast', () => ({ scheduleAppliedFilesToast: vi.fn() }));

vi.mock('~/lib/stores/workbench', () => ({
  workbenchStore: {
    acceptAgentPatchProposal: vi.fn(async () => 'accepted'),
    rejectAgentPatchProposal: vi.fn(async () => undefined),
    acceptAllAgentPatchProposals: vi.fn(async () => undefined),
    retryAutomaticAgentPatchProposals: vi.fn(async () => []),
  },
}));

afterEach(cleanup);
beforeEach(() => vi.clearAllMocks());

function proposal(overrides: Partial<AgentPatchProposal> = {}): AgentPatchProposal {
  const filePath = '/home/project/src/example.ts';
  return {
    id: 'artifact:file',
    artifactId: 'artifact',
    messageId: 'message',
    actionId: 'file',
    filePath,
    relativePath: 'src/example.ts',
    originalContent: '',
    proposedContent: 'export const example = 1;',
    hunks: buildReviewableDiffHunks(filePath, '', 'export const example = 1;'),
    status: 'failed',
    createdAt: '2026-10-22T00:00:00Z',
    updatedAt: '2026-10-22T00:00:00Z',
    error: 'The workspace did not confirm this change.',
    ...overrides,
  };
}

function renderQueue(proposals: AgentPatchProposal[], autoApplyEnabled = true, language = 'en') {
  return render(
    <I18nextProvider i18n={createI18nInstance(language)}>
      <AgentPatchReviewQueue proposals={proposals} autoApplyEnabled={autoApplyEnabled} />
    </I18nextProvider>,
  );
}

describe('AI patch review presentation', () => {
  it.each([
    ['en', '1 change could not be applied. Open the details to retry.', 'Details and retry', 'Retry this change'],
    [
      'fr',
      '1 modification n’a pas pu être appliquée. Ouvrez les détails pour réessayer.',
      'Détails et nouvelle tentative',
      'Réessayer cette modification',
    ],
  ])(
    'keeps a failed change visible with collapsed details and an explicit retry in %s',
    async (language, summary, details, retry) => {
      const change = proposal();
      const { container } = renderQueue([change], true, language);
      expect(screen.getByRole('status').textContent).toBe(summary);

      const disclosure = container.querySelector('details')!;
      expect(disclosure.open).toBe(false);
      expect(screen.queryByRole('button', { name: retry })).toBeNull();
      expect(workbenchStore.acceptAgentPatchProposal).not.toHaveBeenCalled();
      expect(workbenchStore.acceptAllAgentPatchProposals).not.toHaveBeenCalled();
      fireEvent.click(screen.getByText(details));
      expect(disclosure.open).toBe(true);
      expect(screen.getByText(change.error!).closest('details')?.open).toBe(true);
      await waitFor(() => expect(screen.getByRole('button', { name: retry })).toBeTruthy());
      fireEvent.click(screen.getByRole('button', { name: retry }));
      expect(workbenchStore.retryAutomaticAgentPatchProposals).toHaveBeenCalledExactlyOnceWith([change.id]);
      expect(screen.queryByRole('checkbox')).toBeNull();
      expect(screen.queryByText(/accept|reject/i)).toBeNull();
    },
  );

  it.each([{ conflit: true }, { relueDeLaBase: true }, { tronquee: true }])(
    'explains unsafe changes without allowing a manual override: %j',
    async (flags) => {
      const { container } = renderQueue([proposal(flags)]);
      fireEvent.click(container.querySelector('summary')!);
      await waitFor(() => expect(screen.getByRole('article')).toBeTruthy());
      expect(screen.queryByRole('button', { name: /Retry/ })).toBeNull();
      expect(screen.getByText(/cannot be retried safely/)).toBeTruthy();
      expect(screen.queryByText(/accept|reject/i)).toBeNull();
      expect(workbenchStore.retryAutomaticAgentPatchProposals).not.toHaveBeenCalled();
    },
  );

  it('offers only the safe retry in a mixed queue', async () => {
    const { container } = renderQueue([proposal({ id: 'safe' }), proposal({ id: 'blocked', relueDeLaBase: true })]);
    fireEvent.click(container.querySelector('summary')!);

    const retry = await screen.findByRole('button', { name: 'Retry this change' });
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(screen.getByText(/cannot be retried safely/)).toBeTruthy();
    fireEvent.click(retry);
    expect(workbenchStore.retryAutomaticAgentPatchProposals).toHaveBeenCalledExactlyOnceWith(['safe']);
  });

  it('offers Undo only for confirmed results and retains their proposal identities in a mixed batch', async () => {
    const changes = ['confirmed', 'failed', 'ignored'].map((id) => proposal({ id, relativePath: `${id}.ts` }));
    vi.mocked(workbenchStore.retryAutomaticAgentPatchProposals).mockResolvedValueOnce([
      { id: 'confirmed', status: 'accepted' },
      { id: 'failed', status: 'failed' },
      { id: 'ignored', status: 'ignored' },
    ]);

    const { container } = renderQueue(changes);
    fireEvent.click(container.querySelector('summary')!);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Retry these changes' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Retry these changes' }));
    await waitFor(() => expect(scheduleAppliedFilesToast).toHaveBeenCalledExactlyOnceWith('confirmed.ts', 'confirmed'));
  });

  it('does not revive manual review for an old persisted preference', () => {
    const { container } = renderQueue([proposal({ status: 'pending', error: undefined })], false);
    expect(container.childElementCount).toBe(0);
    expect(workbenchStore.acceptAllAgentPatchProposals).not.toHaveBeenCalled();
  });

  it('does not show a review queue for safe pending changes handled by auto-apply', () => {
    const { container } = renderQueue([proposal({ status: 'pending', error: undefined })]);
    expect(container.childElementCount).toBe(0);
  });
});

it.each([
  ['fr', 'Réessayer cette modification', 'Demandez à l’agent de repartir des fichiers actuels.'],
  ['en', 'Retry this change', 'Ask the agent to regenerate them from your current files.'],
])(
  'updates open Retry controls after Stop and leaves only new live changes actionable in %s',
  async (language, retry, guidance) => {
    const old = proposal();
    const current = proposal({ id: 'new', relativePath: 'src/current.ts' });

    const queue = (rows: AgentPatchProposal[]) => (
      <I18nextProvider i18n={createI18nInstance(language)}>
        <AgentPatchReviewQueue proposals={rows} />
      </I18nextProvider>
    );

    const view = render(queue([old]));
    fireEvent.click(view.container.querySelector('summary')!);
    await screen.findByRole('button', { name: retry });

    const stopped = { ...old, stopped: true };
    view.rerender(queue([stopped]));

    const stale = screen.queryByRole('button', { name: retry });

    if (stale) {
      fireEvent.click(stale);
    }

    expect(workbenchStore.retryAutomaticAgentPatchProposals).not.toHaveBeenCalled();
    expect(stale).toBeNull();
    expect(screen.getByText(old.error!)).toBeTruthy();
    expect(view.container.textContent).toContain(guidance);
    view.rerender(queue([stopped, current]));
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(view.container.textContent).toContain(guidance);
    fireEvent.click(screen.getByRole('button', { name: retry }));
    expect(workbenchStore.retryAutomaticAgentPatchProposals).toHaveBeenCalledExactlyOnceWith(['new']);
  },
);

describe('conversation status', () => {
  it.each([
    ['en', false],
    ['fr', true],
  ] as const)('keeps 70 failures and raw diagnostics outside the conversation in %s', async (language, restored) => {
    const rows = Array.from({ length: 70 }, (_, index) =>
      proposal({
        id: String(index),
        relativePath: 'src/pages/Overview' + index + '.tsx',
        error: 'Missing import: ./dependency',
        relueDeLaBase: restored,
      }),
    );

    const host = document.body.appendChild(document.createElement('div'));

    const { container } = render(
      <I18nextProvider i18n={createI18nInstance(language)}>
        <AgentPatchReviewQueue proposals={rows} conversation panelHost={host} />
      </I18nextProvider>,
    );
    expect(container.querySelectorAll('article,details,pre')).toHaveLength(0);
    expect(container.textContent).not.toMatch(/70|Overview|Missing import/);
    expect(screen.getByRole('status').textContent).toMatch(restored ? /précédents/ : /couldn’t apply/i);

    const trigger = screen.getByRole('button');
    fireEvent.click(trigger);

    expect(screen.queryByRole('dialog')).toBeNull();

    const dialog = await screen.findByTestId('agent-advanced-panel');
    expect(container.contains(dialog)).toBe(false);
    expect(dialog.querySelectorAll('article')).toHaveLength(70);
    expect(dialog.textContent).toContain('Overview69.tsx');
    expect(dialog.textContent).toContain('Missing import');
    expect(dialog.querySelectorAll('.bolt-project-agent-patch-actions button')).toHaveLength(restored ? 0 : 70);
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('agent-advanced-panel')).toBeNull());
    expect(document.activeElement).toBe(trigger);
    host.remove();
    expect(document.querySelector('article')).toBeNull();
    expect(workbenchStore.retryAutomaticAgentPatchProposals).not.toHaveBeenCalled();
  });
});

it('only asks for a decision on a current conflict and never retries on selection', () => {
  const row = proposal({ status: 'pending', conflit: true });
  const keep = vi.fn();
  render(
    <I18nextProvider i18n={createI18nInstance('fr')}>
      <AgentPatchReviewQueue
        proposals={[row, proposal({ id: 'stopped', stopped: true, conflit: true })]}
        conversation
        onKeep={keep}
      />
    </I18nextProvider>,
  );
  expect(screen.getByText(/Vous avez aussi/).textContent).toContain('src/example.ts');
  fireEvent.click(screen.getByRole('button', { name: 'Garder ma version' }));
  expect(keep).toHaveBeenCalledExactlyOnceWith(row);
  expect(workbenchStore.retryAutomaticAgentPatchProposals).not.toHaveBeenCalled();
});
