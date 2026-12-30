import { showCoalescedAppliedToast } from './AppliedFilesToast';
import { AppliedFilesToastBuffer } from './applied-files-toast-buffer';
import { decoderLane } from '~/lib/runtime/agent-lane-writes';
import { constatDeGenerationStore } from '~/lib/stores/constat-de-generation';
import { workbenchStore } from '~/lib/stores/workbench';

// One batch for initial application and both recovery surfaces (chat and Studio).
const buffer = new AppliedFilesToastBuffer();
const reverting = new Set<string>();

let timer: ReturnType<typeof setTimeout> | undefined;
let clearReceipt: (() => void) | undefined;
let isCurrent: (() => boolean) | undefined;
let messageId: string | undefined;
let generation = 0;

function cancelFlush() {
  if (timer) {
    clearTimeout(timer);
  }

  timer = undefined;
}

function closeToast() {
  clearReceipt?.();
  clearReceipt = undefined;
}

function flush() {
  cancelFlush();

  if (!isCurrent?.()) {
    return;
  }

  const { files, proposalIds: displayedIds } = buffer.snapshot();

  if (!displayedIds.length) {
    return;
  }

  const renderedGeneration = generation;
  clearReceipt = showCoalescedAppliedToast(
    files,
    {
      isCurrent,
      onUndoAll: () => {
        if (generation !== renderedGeneration) {
          return;
        }

        // Never extend an already confirmed undo to new, unseen arrivals.
        if (buffer.snapshot().proposalIds.length !== displayedIds.length) {
          flush();
          return;
        }

        buffer.reset();
        cancelFlush();

        const consumedGeneration = ++generation;

        for (const id of displayedIds) {
          reverting.add(id);
        }
        void Promise.allSettled(
          displayedIds.map(async (id) => {
            try {
              const row = workbenchStore.agentPatchProposals.get()[id];

              if (row && workbenchStore.unsavedFiles.get().has(row.filePath)) {
                return;
              }

              await workbenchStore.revertAgentPatchProposal(id);
            } finally {
              reverting.delete(id);
            }
          }),
        ).then(() => {
          if (generation === consumedGeneration && buffer.isEmpty() && isCurrent?.()) {
            // The store can refuse an undo. Keep confirmed writes that were not reverted.
            for (const id of displayedIds) {
              const row = workbenchStore.agentPatchProposals.get()[id];

              if (row?.status === 'accepted') {
                buffer.add(row.relativePath, id);
              }
            }

            if (buffer.isEmpty()) {
              closeToast();
            } else {
              flush();
            }
          }
        });
      },
      onDismissAll: () => {
        if (generation !== renderedGeneration) {
          return;
        }

        const pending = buffer.snapshot();
        buffer.reset();
        cancelFlush();
        generation++;

        // Closing what was displayed must not discard a newly confirmed, unseen file.
        pending.proposalIds.forEach((id, index) => {
          if (!displayedIds.includes(id)) {
            buffer.add(pending.files[index], id);
          }
        });

        if (buffer.isEmpty()) {
          closeToast();
        } else {
          flush();
        }
      },
    },
    constatDeGenerationStore.get(),
  );
}

export function scheduleAppliedFilesToast(filePath: string, proposalId: string) {
  if (reverting.has(proposalId)) {
    return;
  }

  const source = workbenchStore.agentPatchProposals.get()[proposalId]?.messageId;
  const turn = source ? (decoderLane(source)?.messageId ?? source) : undefined;

  if (!isCurrent?.() || messageId !== turn) {
    closeToast();
    buffer.reset();
    generation++;
    messageId = turn;
    isCurrent = workbenchStore.captureRuntimeScope();
  }

  buffer.add(filePath, proposalId);
  cancelFlush();
  timer = setTimeout(flush, 80);
}
