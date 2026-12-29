import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { AppliedFilesToast } from './AppliedFilesToast';
import { PatchEvidenceTarget } from './PatchEvidence';
import { scheduleAppliedFilesToast } from './schedule-applied-files-toast';
import { PanelErrorBoundary } from '~/components/ui/PanelBoundary';
import { generationEstHonnete } from '~/lib/runtime/generation-incomplete';
import { workbenchStore, type AgentPatchProposal } from '~/lib/stores/workbench';
import type { ActionAlert } from '~/types/actions';
import { canRetryAgentPatchAutomatically, propositionsAMontrer } from '~/utils/agent-auto-apply';

function focusPanel(node: HTMLElement | null) {
  node?.focus({ preventScroll: true });
}

export function AgentPatchReviewQueue({
  proposals,
  conversation = false,
  panelHost,
  applied,
  active = true,
  storageWarning,
  onDismissWarning,
  hasReplyNotice,
  onKeep,
  expanded = false,
}: {
  proposals: AgentPatchProposal[];
  autoApplyEnabled?: boolean;
  conversation?: boolean;
  panelHost?: HTMLElement | null;
  applied?: Parameters<typeof AppliedFilesToast>[0];
  active?: boolean;
  storageWarning?: ActionAlert;
  onDismissWarning?: () => void;
  hasReplyNotice?: boolean;
  onKeep?: (proposal: AgentPatchProposal) => void;
  expanded?: boolean;
}) {
  const { t } = useTranslation();

  // A stored manual-review preference must not resurrect Accept/Reject controls.
  const visibleProposals = useMemo(() => propositionsAMontrer(proposals, true), [proposals]);
  const [detailsOpen, setDetailsOpen] = useState(expanded);

  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  const close = () => {
    setDetailsOpen(false);
    trigger.current?.focus();
  };

  useEffect(() => {
    if (!conversation || !detailsOpen) {
      return undefined;
    }

    // The IDE handles Escape in window capture. Only claim it for focus inside this panel.
    const onKey = (event: KeyboardEvent) => {
      if (
        event.key === 'Escape' &&
        event.target instanceof Node &&
        document.getElementById(panelId)?.contains(event.target)
      ) {
        event.preventDefault();
        event.stopPropagation();
        close();
      }
    };

    window.addEventListener('keydown', onKey, true);

    return () => window.removeEventListener('keydown', onKey, true);
  }, [conversation, detailsOpen, panelId]);

  useEffect(() => {
    if (!active) {
      setDetailsOpen(false);
    }
  }, [active]);

  if (!visibleProposals.length && !applied && !storageWarning) {
    return null;
  }

  const retryable = visibleProposals.filter(canRetryAgentPatchAutomatically);

  if (conversation) {
    const conflicts = visibleProposals.filter((row) => row.conflit && !row.stopped && row.status === 'pending');
    return (
      <div data-testid="agent-change-status" className="text-sm text-bolt-elements-textPrimary">
        {storageWarning && <span role="alert">{t('baseChatAst.patch.saveUnconfirmed')}</span>}
        {!storageWarning &&
          !hasReplyNotice &&
          !visibleProposals.length &&
          applied?.constat &&
          !generationEstHonnete(applied.constat) && <span role="status">{t('baseChatAst.patch.incomplete')}</span>}
        {!storageWarning && !hasReplyNotice && visibleProposals.length > 0 && !conflicts.length && (
          <span role="status">
            {t(
              visibleProposals.every((row) => row.relueDeLaBase)
                ? 'baseChatAst.patch.history'
                : 'baseChatAst.patch.unapplied',
            )}
          </span>
        )}
        {conflicts.map((row) => (
          <p key={row.id} className="break-words">
            {t('baseChatAst.patch.conflict', { file: row.relativePath })}
            <button type="button" className="min-h-[44px] underline px-2" onClick={() => onKeep?.(row)}>
              {t('baseChatAst.patch.keep')}
            </button>
          </p>
        ))}
        <button
          type="button"
          ref={trigger}
          className="min-h-[44px] underline px-1 text-xs text-bolt-elements-textSecondary"
          aria-expanded={detailsOpen}
          aria-controls={detailsOpen ? panelId : undefined}
          onClick={() => setDetailsOpen(!detailsOpen)}
        >
          {t('baseChatAst.patch.inspect')}
        </button>
        {active &&
          detailsOpen &&
          panelHost &&
          createPortal(
            <aside
              id={panelId}
              aria-label={t('baseChatAst.patch.inspect')}
              data-testid="agent-advanced-panel"
              className="min-w-0 overflow-auto border-t border-bolt-elements-borderColor px-2 pb-2 text-sm text-bolt-elements-textPrimary"
              style={{ maxHeight: 'min(38dvh, 45%)' }}
              tabIndex={-1}
              ref={focusPanel}
            >
              <div className="sticky top-0 z-1 flex items-center justify-between bg-bolt-elements-background-depth-1">
                <strong>{t('baseChatAst.patch.inspect')}</strong>
                <button type="button" className="min-h-[44px] min-w-[44px] underline" onClick={close}>
                  {t('baseChatAst.patch.close')}
                </button>
              </div>
              <PanelErrorBoundary panel={t('baseChatAst.patch.inspect')}>
                {storageWarning && (
                  <section>
                    <strong>{storageWarning.title}</strong>
                    <p>{storageWarning.description}</p>
                    <button type="button" className="min-h-[44px] underline" onClick={onDismissWarning}>
                      {t('baseChatAst.patch.dismissWarning')}
                    </button>
                  </section>
                )}
                {applied && <AppliedFilesToast {...applied} />}
                <AgentPatchReviewQueue proposals={visibleProposals} expanded />
                <PatchEvidenceTarget />
              </PanelErrorBoundary>
            </aside>,
            panelHost,
          )}
      </div>
    );
  }

  const retry = async (ids: string[]) => {
    const results = await workbenchStore.retryAutomaticAgentPatchProposals(ids);

    for (const result of results) {
      const proposal = proposals.find(({ id }) => id === result.id);

      // Only confirmed writes enter the same Undo batch used by initial auto-apply.
      if (result.status === 'accepted' && proposal) {
        scheduleAppliedFilesToast(proposal.relativePath, proposal.id);
      }
    }
  };

  const retryAll = () => void retry(retryable.map(({ id }) => id));

  return (
    <section
      className="bolt-project-agent-patch-review bolt-project-agent-patch-review--automatic"
      aria-label={t('chat.copy.aiPatchReviewQueue_b6f83c83')}
    >
      <details
        open={detailsOpen}
        onToggle={(event) => setDetailsOpen(event.currentTarget.open)}
        className="bolt-project-agent-patch-review-details"
      >
        <summary className="cursor-pointer text-sm focus-visible:outline focus-visible:outline-2">
          <span role="status">
            {t(retryable.length ? 'baseChatAst.patch.failed' : 'baseChatAst.patch.notApplied', {
              count: visibleProposals.length,
            })}
          </span>
          <span className="sr-only">
            {t(retryable.length ? 'baseChatAst.patch.detailsAndRetry' : 'baseChatAst.patch.detailsOnly')}
          </span>
        </summary>
        <div hidden={!detailsOpen}>
          {retryable.length > 1 && (
            <div className="bolt-project-agent-patch-review-head">
              <div className="bolt-project-agent-patch-review-bulk">
                <button type="button" onClick={retryAll}>
                  {t('baseChatAst.patch.retryChanges')}
                </button>
              </div>
            </div>
          )}
          {!retryable.length && <p>{t('baseChatAst.patch.regenerateSafely')}</p>}
          <div className="bolt-project-agent-patch-review-list">
            {visibleProposals.map((proposal) => {
              return (
                <article key={proposal.id} className="bolt-project-agent-patch-card" data-status={proposal.status}>
                  <div className="bolt-project-agent-patch-card-head">
                    <div>
                      <strong title={proposal.relativePath}>{proposal.relativePath}</strong>
                    </div>
                    {canRetryAgentPatchAutomatically(proposal) && (
                      <div className="bolt-project-agent-patch-actions">
                        <button type="button" onClick={() => void retry([proposal.id])}>
                          {t('baseChatAst.patch.retryChange')}
                        </button>
                      </div>
                    )}
                  </div>
                  {retryable.length > 0 && !canRetryAgentPatchAutomatically(proposal) ? (
                    <p>{t('baseChatAst.patch.regenerateSafely')}</p>
                  ) : null}
                  {proposal.error ? <p className="bolt-project-agent-patch-error">{proposal.error}</p> : null}
                  <details className="bolt-project-agent-patch-hunks-toggle">
                    <summary>
                      <span className="bolt-project-agent-patch-hunks-toggle-label">
                        {t('chat.copy.showDiff_78016e77')}
                        <span className="bolt-project-agent-patch-hunks-toggle-count">
                          {t('baseChatAst.counts.hunks', { count: proposal.hunks.length })}
                        </span>
                      </span>
                      <span className="bolt-project-agent-patch-hunks-toggle-chevron i-ph:caret-down" aria-hidden />
                    </summary>
                    <div className="bolt-project-agent-patch-hunks">
                      {proposal.hunks.map((hunk, index) => {
                        return (
                          <div
                            key={hunk.id}
                            className="bolt-project-agent-patch-hunk bolt-project-agent-patch-hunk--flat"
                          >
                            <div className="bolt-project-agent-patch-hunk-head">
                              <span>
                                {t('chat.copy.hunk_1920d3ca')} {index + 1}
                              </span>
                              <span>
                                -{hunk.oldStart},{hunk.oldLines} +{hunk.newStart},{hunk.newLines}
                              </span>
                            </div>
                            <pre
                              aria-label={t('chat.copy.diffHunkValue0ForValue1_15b99314', {
                                value0: index + 1,
                                value1: proposal.relativePath,
                              })}
                            >
                              {hunk.lines.map((line) => (
                                <code key={line.id} data-line-type={line.type}>
                                  {line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' '}
                                  {line.content}
                                </code>
                              ))}
                            </pre>
                          </div>
                        );
                      })}
                    </div>
                  </details>
                </article>
              );
            })}
          </div>
        </div>
      </details>
    </section>
  );
}
