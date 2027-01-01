import * as Dialog from '@radix-ui/react-dialog';
import type { Message } from 'ai';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PatchEvidenceTarget } from './PatchEvidence';
import { groupPatchAttempts } from './group-patch-attempts';
import { scheduleAppliedFilesToast } from './schedule-applied-files-toast';
import { decoderLane } from '~/lib/runtime/agent-lane-writes';
import { workbenchStore, type AgentPatchProposal } from '~/lib/stores/workbench';
import { canRetryAgentPatchAutomatically, propositionsAMontrer } from '~/utils/agent-auto-apply';

export function AgentPatchReviewQueue({
  proposals,
  conversation = false,
  isStreaming = false,
  buildMessages,
  expanded = false,
}: {
  proposals: AgentPatchProposal[];
  autoApplyEnabled?: boolean;
  conversation?: boolean;
  isStreaming?: boolean;
  buildMessages?: readonly Message[];
  expanded?: boolean;
}) {
  const { t, i18n } = useTranslation();

  // A stored manual-review preference must not resurrect Accept/Reject controls.
  const visibleProposals = useMemo(() => propositionsAMontrer(proposals, true), [proposals]);
  const [detailsOpen, setDetailsOpen] = useState(expanded);

  if (!visibleProposals.length) {
    return null;
  }

  const retryable = visibleProposals.filter(canRetryAgentPatchAutomatically);

  if (conversation) {
    // Only visible build replies with a failed proposal carry their own verdict.
    const replies = new Set(
      (isStreaming ? undefined : buildMessages)
        ?.filter(
          ({ role, annotations }) =>
            role === 'assistant' &&
            !annotations?.includes('hidden') &&
            !annotations?.some(
              (item) => item && typeof item === 'object' && 'type' in item && item.type === 'consigneSansFichier',
            ),
        )
        .map(({ id }) => id),
    );
    const needsReview =
      !isStreaming &&
      visibleProposals.some(
        ({ status, messageId }) =>
          status !== 'failed' || !messageId || !replies.has(decoderLane(messageId)?.messageId ?? messageId),
      );

    const safeRetry =
      retryable.length === visibleProposals.length && !visibleProposals.some((row) => row.missingImport);

    const status = t(safeRetry ? 'baseChatAst.patch.tryAgain' : 'baseChatAst.patch.startFresh');

    return (
      <Dialog.Root>
        <div
          data-testid="agent-change-status"
          className="flex items-center gap-2 text-sm text-bolt-elements-textPrimary"
        >
          {needsReview && (
            <span role="status" className="min-w-0 flex-1">
              {t('baseChatAst.patch.startFresh')}
            </span>
          )}
          <Dialog.Trigger className="min-h-[44px] min-w-[44px] flex-1 underline px-1">
            {t(safeRetry ? 'baseChatAst.patch.detailsAndRetry' : 'baseChatAst.patch.detailsOnly')}
          </Dialog.Trigger>
        </div>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[9998] bg-black/50" />
          <Dialog.Content
            className="bolt-project-ide-shell fixed z-[9999] bg-bolt-elements-background-depth-1 text-bolt-elements-textPrimary rounded-xl shadow-xl"
            style={{
              left: '50%',
              top: '50%',
              transform: 'translate(-50%, -50%)',
              width: 'min(44rem, 96vw)',
              height: 'auto',
              maxHeight: '90dvh',
              overflowY: 'auto',
              padding: '0 12px 12px',
              overscrollBehavior: 'contain',
              display: 'block',
            }}
          >
            <div className="sticky top-0 z-1 flex items-center justify-between gap-2 bg-bolt-elements-background-depth-1">
              <Dialog.Title className="text-sm font-semibold">{t('baseChatAst.patch.detailsOnly')}</Dialog.Title>
              <Dialog.Close className="min-h-[44px] min-w-[44px] text-sm underline">
                {t('baseChatAst.patch.close')}
              </Dialog.Close>
            </div>
            <Dialog.Description className="sr-only">{status}</Dialog.Description>
            <AgentPatchReviewQueue proposals={visibleProposals} expanded />
            <PatchEvidenceTarget />
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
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

  const { groups, totals, positions } = groupPatchAttempts(visibleProposals);

  const formatTime = (value: string) => {
    const date = new Date(value);

    return Number.isNaN(date.getTime()) ? value : date.toLocaleString(i18n.language);
  };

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
            {groups.map((group) => {
              const first = group[0];
              const repeated = (totals.get(first.relativePath) ?? 0) > 1;

              return (
                <article key={first.id} className="bolt-project-agent-patch-card" data-status={first.status}>
                  <strong className="break-words" title={first.relativePath}>
                    {first.relativePath}
                  </strong>
                  {group.length > 1 && <p>{t('baseChatAst.patch.identical', { total: group.length })}</p>}
                  {first.error ? <p className="bolt-project-agent-patch-error">{first.error}</p> : null}
                  {group.map((proposal) => (
                    <div
                      key={proposal.id}
                      data-proposal-id={proposal.id}
                      data-message-id={proposal.messageId}
                      data-status={proposal.status}
                      className="min-w-0 space-y-2"
                    >
                      <div className="bolt-project-agent-patch-card-head flex-wrap">
                        {repeated && (
                          <div className="min-w-0 break-words text-xs">
                            {t(
                              proposal.status === 'failed'
                                ? 'baseChatAst.patch.attemptFailed'
                                : 'baseChatAst.patch.attemptPending',
                              { number: positions.get(proposal.id) },
                            )}
                            {' · '}
                            <time dateTime={proposal.createdAt}>{formatTime(proposal.createdAt)}</time>
                          </div>
                        )}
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
                    </div>
                  ))}
                </article>
              );
            })}
          </div>
        </div>
      </details>
    </section>
  );
}
