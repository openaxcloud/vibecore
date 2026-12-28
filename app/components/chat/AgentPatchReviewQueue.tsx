import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { scheduleAppliedFilesToast } from './schedule-applied-files-toast';
import { workbenchStore, type AgentPatchProposal } from '~/lib/stores/workbench';
import { canRetryAgentPatchAutomatically, propositionsAMontrer } from '~/utils/agent-auto-apply';

export function AgentPatchReviewQueue({ proposals }: { proposals: AgentPatchProposal[]; autoApplyEnabled?: boolean }) {
  const { t } = useTranslation();

  // A stored manual-review preference must not resurrect Accept/Reject controls.
  const visibleProposals = useMemo(() => propositionsAMontrer(proposals, true), [proposals]);
  const [detailsOpen, setDetailsOpen] = useState(false);

  if (!visibleProposals.length) {
    return null;
  }

  const retryable = visibleProposals.filter(canRetryAgentPatchAutomatically);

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
