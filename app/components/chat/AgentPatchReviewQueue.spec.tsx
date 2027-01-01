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

function renderQueue(proposals: AgentPatchProposal[], autoApplyEnabled = true, language: 'en' | 'fr' = 'en') {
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
  ] as const)(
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
] as const)(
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
  it('keeps the review signal for a hidden reply alongside a visible failed reply', () => {
    const visible = proposal();
    const hidden = proposal({ id: 'hidden', messageId: 'prior', relueDeLaBase: true });

    const { rerender } = render(
      <I18nextProvider i18n={createI18nInstance('en')}>
        <AgentPatchReviewQueue
          conversation
          proposals={[visible, hidden]}
          buildMessages={[
            { id: visible.messageId, role: 'assistant', content: 'Current' },
            { id: hidden.messageId, role: 'assistant', content: 'Earlier', annotations: ['hidden'] },
          ]}
        />
      </I18nextProvider>,
    );
    expect(screen.getByRole('status').textContent).toBe('Some changes need review.');
    rerender(
      <I18nextProvider i18n={createI18nInstance('en')}>
        <AgentPatchReviewQueue
          conversation
          proposals={[visible]}
          buildMessages={[{ id: visible.messageId, role: 'assistant', content: 'Current' }]}
        />
      </I18nextProvider>,
    );
    expect(screen.queryByRole('status')).toBeNull();
  });

  it.each(['fr', 'en'] as const)('signals restored pending review even with a matching reply in %s', (language) => {
    const pending = proposal({ relueDeLaBase: true, status: 'pending' });
    render(
      <I18nextProvider i18n={createI18nInstance(language)}>
        <AgentPatchReviewQueue
          conversation
          proposals={[pending]}
          buildMessages={[{ id: pending.messageId, role: 'assistant', content: 'Draft' }]}
        />
      </I18nextProvider>,
    );
    expect(screen.getByRole('status').textContent).toBe(
      language === 'fr' ? 'Certaines modifications restent à vérifier.' : 'Some changes need review.',
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });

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
    const { container } = render(
      <I18nextProvider i18n={createI18nInstance(language)}>
        <AgentPatchReviewQueue proposals={rows} conversation />
      </I18nextProvider>,
    );
    expect(container.querySelectorAll('article,details,pre')).toHaveLength(0);
    expect(container.textContent).not.toMatch(/70|Overview|Missing import/);
    expect(screen.getByRole('status').textContent).toBe(
      restored ? 'Certaines modifications restent à vérifier.' : 'Some changes need review.',
    );
    expect(screen.getByRole('button').textContent).toMatch(
      restored ? /Détails des modifications/ : /Details and retry/i,
    );

    const trigger = screen.getByRole('button');
    fireEvent.click(trigger);

    const dialog = await screen.findByRole('dialog');
    expect(container.contains(dialog)).toBe(false);
    expect(dialog.querySelectorAll('article')).toHaveLength(70);
    expect(dialog.textContent).toContain('Overview69.tsx');
    expect(dialog.textContent).toContain('Missing import');
    expect(dialog.querySelectorAll('.bolt-project-agent-patch-actions button')).toHaveLength(restored ? 0 : 70);
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.querySelector('article')).toBeNull();
    expect(workbenchStore.retryAutomaticAgentPatchProposals).not.toHaveBeenCalled();
  });
});

describe('Patch attempt history', () => {
  function failure(id: string, overrides: Partial<AgentPatchProposal> = {}) {
    return proposal({
      id,
      messageId: 'turn-' + id,
      relativePath: 'src/App.test.tsx',
      filePath: '/home/project/src/App.test.tsx',
      error: 'Missing import',
      missingImport: { filePath: 'src/App.test.tsx', importSpecifier: './App' },
      validationDiagnostic: {
        scope: 'file',
        stageKey: 'workbenchRuntime.patch.stage.validation',
        reasonKey: 'workbenchRuntime.patch.reason.import',
      },
      ...overrides,
    });
  }

  it.each(['en', 'fr'] as const)('counts proposals and keeps independent retries in %s', async (language) => {
    const eight = Array.from({ length: 8 }, (_, index) => proposal({ id: String(index), relativePath: index + '.ts' }));
    const byId = Object.fromEntries([...eight, failure('a'), failure('a')].map((row) => [row.id, row]));
    const first = renderQueue(Object.values(byId), true, language);
    expect(screen.getByRole('status').textContent).toMatch(/^9 /);
    first.unmount();

    const { container } = renderQueue([...Object.values(byId), failure('b')], true, language);
    expect(screen.getByRole('status').textContent).toMatch(/^10 /);
    fireEvent.click(container.querySelector('summary')!);

    const cards = await screen.findAllByRole('article');
    expect(cards).toHaveLength(9);
    expect(screen.getAllByText('src/App.test.tsx')).toHaveLength(1);
    expect(screen.getAllByText('Missing import')).toHaveLength(1);
    expect(screen.getByText(language === 'fr' ? '2 tentatives identiques' : '2 identical attempts')).toBeTruthy();

    const card = screen.getByText('src/App.test.tsx').closest('article')!;
    expect(card.querySelectorAll('details')).toHaveLength(2);
    expect(card.querySelectorAll('time')).toHaveLength(2);

    const buttons = card.querySelectorAll('button');
    expect(buttons).toHaveLength(2);
    fireEvent.click(buttons[1]);
    expect(workbenchStore.retryAutomaticAgentPatchProposals).toHaveBeenCalledExactlyOnceWith(['b']);
  });

  it.each([
    { originalContent: 'different' },
    { proposedContent: 'different' },
    { filePath: '/another/src/App.test.tsx' },
    { missingImport: undefined },
    { missingImport: { filePath: 'src/App.test.tsx', importSpecifier: './Other' } },
    { validationDiagnostic: undefined },
    { stopped: true },
    { status: 'pending', relueDeLaBase: true },
    { error: 'Another error' },
  ] satisfies Partial<AgentPatchProposal>[])('separates distinct or uncertain attempts %j', (change) => {
    const { container } = renderQueue([failure('a'), failure('b', change)]);
    expect(container.querySelectorAll('article')).toHaveLength(2);
    expect(container.querySelectorAll('time')).toHaveLength(2);
  });

  it('keeps a hidden historical failure signalled even when its detail is grouped', async () => {
    const latest = failure('new', { createdAt: '2026-10-23T00:00:00Z' });
    const older = failure('old');
    render(
      <I18nextProvider i18n={createI18nInstance('en')}>
        <AgentPatchReviewQueue
          conversation
          proposals={[latest, older]}
          buildMessages={[
            { id: latest.messageId, role: 'assistant', content: 'Current' },
            { id: older.messageId, role: 'assistant', content: 'Earlier', annotations: ['hidden'] },
          ]}
        />
      </I18nextProvider>,
    );
    expect(screen.getByRole('status').textContent).toBe('Some changes need review.');
    fireEvent.click(screen.getByRole('button'));

    const card = await screen.findByRole('article');
    expect(card.querySelector('[data-message-id="turn-new"]')?.textContent).toContain('Attempt 2 failed');
    expect(card.querySelector('[data-message-id="turn-old"]')?.textContent).toContain('Attempt 1 failed');
    fireEvent.click(screen.getByRole('button', { name: 'Retry these changes' }));
    expect(workbenchStore.retryAutomaticAgentPatchProposals).toHaveBeenCalledExactlyOnceWith(['new', 'old']);
  });

  it('keeps restored failures separate when both diagnostics were lost', () => {
    const restored = { relueDeLaBase: true, validationDiagnostic: undefined, missingImport: undefined };
    const { container } = renderQueue([failure('a', restored), failure('b', restored)]);
    expect(container.querySelectorAll('article')).toHaveLength(2);
    expect(container.querySelectorAll('button')).toHaveLength(0);
    expect(screen.getByText(/Attempt 1 /)).toBeTruthy();
    expect(screen.getByText(/Attempt 2 /)).toBeTruthy();
  });
});
