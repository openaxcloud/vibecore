import { atom } from 'nanostores';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  formatAppliedFilesToastCopy,
  formatAppliedFilesToastPlural,
  getAppliedFilesToastCopy,
} from '~/lib/i18n/catalogs/applied-files-toast';
import { generationEstHonnete, type ConstatDeGeneration } from '~/lib/runtime/generation-incomplete';

// The project owns the receipt. No global portal, timeout or fallback over Preview.
export const appliedFilesReceipt = atom<
  (Parameters<typeof AppliedFilesToast>[0] & { isCurrent: () => boolean }) | undefined
>();

export function AppliedFilesToast({
  files,
  onDismissAll,
  onUndoAll,
  constat,
}: {
  files: string[];
  onDismissAll: () => void;
  onUndoAll: () => void;

  /*
   * Absent = rien à signaler, on garde le message d'origine. Présent et
   * malhonnête, le bandeau DIT que la génération s'est arrêtée en route plutôt
   * que d'annoncer un succès que le disque contredit.
   */
  constat?: ConstatDeGeneration;
}) {
  const { i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language;
  const copy = getAppliedFilesToastCopy(language);
  const [reviewed, setReviewed] = useState<string[]>();

  const appliedTitle = formatAppliedFilesToastPlural(language, files.length, {
    one: copy['appliedFilesToast.title_one'],
    other: copy['appliedFilesToast.title_other'],
  });

  return (
    <div className="bolt-agent-applied-toast">
      <div className="bolt-agent-applied-toast-head" role="status" aria-live="polite">
        <strong>{appliedTitle}</strong>
        {constat && !generationEstHonnete(constat) && (
          <span className="bolt-agent-applied-toast-incomplete">
            {copy['appliedFilesToast.incomplete']}
            {constat.entreesManquantes.length > 0
              ? ` ${formatAppliedFilesToastCopy(copy['appliedFilesToast.missingEntry'], {
                  module: constat.entreesManquantes.join(', '),
                })}`
              : ''}
          </span>
        )}
      </div>
      <details>
        <summary>{copy['appliedFilesToast.details']}</summary>
        {(!constat || generationEstHonnete(constat)) && <p>{copy['appliedFilesToast.description']}</p>}
        <ul>
          {files.map((file, index) => (
            <li key={index + ':' + file} title={file}>
              {file}
            </li>
          ))}
        </ul>
      </details>
      <div className="bolt-agent-applied-toast-actions">
        {reviewed === files ? (
          <>
            <button
              type="button"
              onClick={() => {
                setReviewed(undefined);
                onUndoAll();
              }}
            >
              {copy['appliedFilesToast.confirm']}
            </button>
            <button type="button" onClick={() => setReviewed(undefined)}>
              {copy['appliedFilesToast.cancel']}
            </button>
          </>
        ) : (
          <>
            <button type="button" onClick={() => setReviewed(files)}>
              {copy['appliedFilesToast.undoAll']}
            </button>
            <button type="button" onClick={onDismissAll}>
              {copy['appliedFilesToast.dismissAll']}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

export function showCoalescedAppliedToast(
  files: string[],
  callbacks: { onUndoAll: () => void; onDismissAll?: () => void; isCurrent?: () => boolean },

  /*
   * Le constat d'honnêteté du tour, quand il y en a un. Absent = rien à
   * signaler. Présent et malhonnête, le bandeau change de MESSAGE (« la
   * génération s'est arrêtée en route ») ET de TON : une génération qui n'a pas
   * produit son point d'entrée n'est pas un succès, et une coche verte sur un
   * projet qui ne démarre pas est exactement le mensonge que cette garde
   * existe pour empêcher.
   */
  constat?: ConstatDeGeneration,
) {
  const isCurrent = callbacks.isCurrent ?? (() => true);

  const clear = () => {
    if (appliedFilesReceipt.get() === receipt) {
      appliedFilesReceipt.set(undefined);
    }
  };
  const receipt = {
    files,
    constat,
    isCurrent,
    onDismissAll: () => {
      if (appliedFilesReceipt.get() !== receipt) {
        return;
      }

      clear();
      callbacks.onDismissAll?.();
    },
    onUndoAll: () => {
      if (appliedFilesReceipt.get() === receipt && isCurrent()) {
        callbacks.onUndoAll();
      }
    },
  };
  appliedFilesReceipt.set(receipt);

  return clear;
}
