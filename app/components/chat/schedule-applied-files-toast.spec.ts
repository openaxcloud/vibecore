/** @vitest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { showCoalescedAppliedToast } from './AppliedFilesToast';
import { scheduleAppliedFilesToast } from './schedule-applied-files-toast';
import { type AgentPatchProposal, workbenchStore } from '~/lib/stores/workbench';

vi.mock('./AppliedFilesToast', () => ({ showCoalescedAppliedToast: vi.fn() }));
vi.mock('~/lib/stores/workbench', () => ({
  workbenchStore: {
    revertAgentPatchProposal: vi.fn(),
    unsavedFiles: { get: () => new Set(['/work/a.ts']) },
    agentPatchProposals: { get: vi.fn(() => ({})) },
    captureRuntimeScope: vi.fn(() => () => true),
  },
}));
vi.mock('~/lib/stores/constat-de-generation', () => ({ constatDeGenerationStore: { get: () => undefined } }));

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
});
afterEach(async () => {
  vi.mocked(showCoalescedAppliedToast).mock.lastCall?.[1].onDismissAll?.();
  await vi.runAllTimersAsync();
  document.body.replaceChildren();
  vi.useRealTimers();
});

describe('shared auto-apply and retry notification', () => {
  it('keeps every identity across updates and deduplicates repeated confirmation', () => {
    scheduleAppliedFilesToast('initial.ts', 'initial');
    vi.advanceTimersByTime(80);
    scheduleAppliedFilesToast('retried.ts', 'retried');
    scheduleAppliedFilesToast('retried.ts', 'retried');
    vi.advanceTimersByTime(80);
    expect(showCoalescedAppliedToast).toHaveBeenLastCalledWith(
      ['initial.ts', 'retried.ts'],
      expect.anything(),
      undefined,
    );
    vi.mocked(showCoalescedAppliedToast).mock.lastCall![1].onUndoAll();
    expect(vi.mocked(workbenchStore.revertAgentPatchProposal).mock.calls).toEqual([['initial'], ['retried']]);
  });

  it('preserves the first retried file after the previous notification has closed', () => {
    scheduleAppliedFilesToast('old.ts', 'old');
    vi.advanceTimersByTime(80);
    vi.mocked(showCoalescedAppliedToast).mock.lastCall![1].onDismissAll?.();
    scheduleAppliedFilesToast('new.ts', 'new');
    vi.advanceTimersByTime(80);
    expect(showCoalescedAppliedToast).toHaveBeenLastCalledWith(['new.ts'], expect.anything(), undefined);
    vi.mocked(showCoalescedAppliedToast).mock.lastCall![1].onUndoAll();
    expect(workbenchStore.revertAgentPatchProposal).toHaveBeenCalledExactlyOnceWith('new');
  });
  it('Undo requires renewed confirmation when B arrives before the visible A receipt updates', () => {
    scheduleAppliedFilesToast('a.ts', 'a');
    vi.advanceTimersByTime(80);

    const visible = vi.mocked(showCoalescedAppliedToast).mock.lastCall![1];
    scheduleAppliedFilesToast('b.ts', 'b');
    visible.onUndoAll();
    expect(workbenchStore.revertAgentPatchProposal).not.toHaveBeenCalled();
    vi.mocked(showCoalescedAppliedToast).mock.lastCall![1].onUndoAll();
    expect(vi.mocked(workbenchStore.revertAgentPatchProposal).mock.calls).toEqual([['a'], ['b']]);
  });

  it.each([0, 80])('keeps B arriving during async Undo before/after its flush (%i ms)', async (elapsed) => {
    let finish!: () => void;
    vi.mocked(workbenchStore.revertAgentPatchProposal).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    scheduleAppliedFilesToast('a.ts', 'a');
    vi.advanceTimersByTime(80);

    const old = vi.mocked(showCoalescedAppliedToast).mock.lastCall![1];
    old.onUndoAll();
    scheduleAppliedFilesToast('b.ts', 'b');
    scheduleAppliedFilesToast('a.ts', 'a');
    old.onUndoAll();
    old.onDismissAll?.();
    vi.advanceTimersByTime(elapsed);
    finish();
    await vi.runAllTimersAsync();
    expect(showCoalescedAppliedToast).toHaveBeenLastCalledWith(['b.ts'], expect.anything(), undefined);

    vi.mocked(showCoalescedAppliedToast).mock.lastCall![1].onUndoAll();
    expect(vi.mocked(workbenchStore.revertAgentPatchProposal).mock.calls).toEqual([['a'], ['b']]);
  });

  it('manual dismissal only closes displayed A and retains unseen confirmed B', () => {
    scheduleAppliedFilesToast('a.ts', 'a');
    vi.advanceTimersByTime(80);

    const old = vi.mocked(showCoalescedAppliedToast).mock.lastCall![1];
    scheduleAppliedFilesToast('b.ts', 'b');
    old.onDismissAll?.();
    vi.advanceTimersByTime(80);
    expect(showCoalescedAppliedToast).toHaveBeenLastCalledWith(['b.ts'], expect.anything(), undefined);
    old.onUndoAll();
    expect(workbenchStore.revertAgentPatchProposal).not.toHaveBeenCalled();
    vi.mocked(showCoalescedAppliedToast).mock.lastCall![1].onUndoAll();
    expect(workbenchStore.revertAgentPatchProposal).toHaveBeenCalledExactlyOnceWith('b');
  });
  it('keeps an unsaved user edit and its receipt when undo is confirmed', async () => {
    const row = {
      id: 'user-edit',
      messageId: 'edited',
      filePath: '/work/a.ts',
      relativePath: 'a.ts',
      status: 'accepted',
    } as const;

    const proposals = vi.mocked(workbenchStore.agentPatchProposals.get);
    proposals.mockReturnValue({ [row.id]: row as AgentPatchProposal });

    try {
      scheduleAppliedFilesToast(row.relativePath, row.id);
      vi.advanceTimersByTime(80);
      vi.mocked(showCoalescedAppliedToast).mock.lastCall![1].onUndoAll();
      await vi.runAllTimersAsync();
      expect(workbenchStore.revertAgentPatchProposal).not.toHaveBeenCalled();
      expect(showCoalescedAppliedToast).toHaveBeenCalledTimes(2);
      expect(vi.mocked(showCoalescedAppliedToast).mock.lastCall![0]).toEqual(['a.ts']);
    } finally {
      proposals.mockReturnValue({});
    }
  });

  it('drops the pending flush when the runtime binding changes', () => {
    vi.mocked(workbenchStore.agentPatchProposals.get).mockReturnValueOnce({
      a: { messageId: 'new' } as AgentPatchProposal,
    });
    vi.mocked(workbenchStore.captureRuntimeScope).mockReturnValueOnce(() => false);
    scheduleAppliedFilesToast('a.ts', 'a');
    vi.advanceTimersByTime(80);
    expect(showCoalescedAppliedToast).not.toHaveBeenCalled();
  });
});
