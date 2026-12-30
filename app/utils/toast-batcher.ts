import { toast } from 'react-toastify';

import { showCoalescedAppliedToast } from '~/components/chat/AppliedFilesToast';
import {
  formatClientRuntimeUndoFailure,
  getClientRuntimeResidualCopy,
} from '~/lib/i18n/catalogs/client-runtime-residual';
import { getI18nInstance } from '~/lib/i18n/runtime';
import { constatDeGenerationStore } from '~/lib/stores/constat-de-generation';

const COALESCE_WINDOW_MS = 800;

export interface BatchedFileApplied {
  filePath: string;
  undo?: () => void | Promise<void>;
  isCurrent?: () => boolean;
}

interface BatcherState {
  buffer: Map<string, BatchedFileApplied>;
  timer: ReturnType<typeof setTimeout> | null;
  emit: (entries: BatchedFileApplied[]) => void;
}

/**
 * Runs every undo callback, awaiting async reverts (e.g. remote file writes that can reject with
 * 'Remote file changed', a 5xx, or a locked file). Returns the number of reverts that failed so the
 * caller can decide whether to report a partial-failure to the user instead of silently claiming
 * that every change was undone.
 */
export async function runUndos(undos: ReadonlyArray<NonNullable<BatchedFileApplied['undo']>>): Promise<number> {
  /*
   * Wrap in Promise.resolve().then(undo) so a *synchronous* throw is captured as a settled
   * rejection rather than throwing out of the .map() and rejecting the whole batch.
   */
  const results = await Promise.allSettled(undos.map((undo) => Promise.resolve().then(undo)));

  return results.filter((result) => result.status === 'rejected').length;
}

function defaultEmit(entries: BatchedFileApplied[]): void {
  const files = entries.map((entry) => entry.filePath);

  const undos = entries
    .map((entry) => entry.undo)
    .filter((undo): undo is NonNullable<BatchedFileApplied['undo']> => Boolean(undo));

  const clear = showCoalescedAppliedToast(
    files,
    {
      isCurrent: () => entries.every((entry) => entry.isCurrent?.() !== false),
      onUndoAll: () => {
        runUndos(undos)
          .then((failures) => {
            if (failures > 0) {
              const i18n = getI18nInstance();
              toast.error(formatClientRuntimeUndoFailure(failures, i18n.resolvedLanguage ?? i18n.language));
            } else {
              clear();
            }
          })
          .catch(() => {
            const i18n = getI18nInstance();
            const copy = getClientRuntimeResidualCopy(i18n.resolvedLanguage ?? i18n.language);
            toast.error(copy['clientRuntime.undo.failedGeneric']);
          });
      },
    },

    /*
     * BUG-AGENT-TOAST-HONNETE-001 — le SECOND point d'entrée du bandeau.
     *
     * `AppliedFilesToast` sait dire « la génération s'est arrêtée en route » et
     * `BaseChat.tsx` lui passe bien le constat du tour. Ici, non : ce chemin
     * peignait « les patchs ont bien été appliqués » avec sa coche verte, même
     * sur une génération sans point d'entrée. La moitié visible de la garde
     * était donc contournable par un appelant sur deux — et c'est celui-ci qui
     * sert quand le lot de fichiers est groupé par le batcher.
     *
     * Lecture directe du magasin, comme l'autre appelant : le bandeau n'est pas
     * réactif, il est peint une fois par flush, et c'est l'état À CET INSTANT
     * qui doit être dit.
     */
    constatDeGenerationStore.get(),
  );
}

const state: BatcherState = {
  buffer: new Map(),
  timer: null,
  emit: defaultEmit,
};

function flushNow(): void {
  state.timer = null;

  if (state.buffer.size === 0) {
    return;
  }

  const entries = Array.from(state.buffer.values());
  state.buffer.clear();

  const current = entries.filter((entry) => entry.isCurrent?.() !== false);

  if (current.length) {
    state.emit(current);
  }
}

export function batchFileApplied(entry: BatchedFileApplied): void {
  state.buffer.set(entry.filePath, entry);

  if (state.timer) {
    clearTimeout(state.timer);
  }

  state.timer = setTimeout(flushNow, COALESCE_WINDOW_MS);
}

export function flushPendingToastBatch(): void {
  if (state.timer) {
    clearTimeout(state.timer);
    state.timer = null;
  }

  flushNow();
}

export function resetToastBatcher(emit: (entries: BatchedFileApplied[]) => void = defaultEmit): void {
  if (state.timer) {
    clearTimeout(state.timer);
    state.timer = null;
  }

  state.buffer.clear();
  state.emit = emit;
}
