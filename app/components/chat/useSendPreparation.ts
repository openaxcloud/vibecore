import { useCallback, useRef, useState } from 'react';

/** A ref closes the gap between two events in the same React batch. */
export function useSendPreparation() {
  const owner = useRef<AbortController | null>(null);
  const [pending, setPending] = useState(false);

  const reserve = useCallback((selection: { consume: () => boolean }) => {
    if (owner.current) {
      return undefined;
    }

    const operation = new AbortController();
    owner.current = operation;
    setPending(true);

    const release = () => {
      operation.signal.removeEventListener('abort', release);

      if (owner.current === operation) {
        owner.current = null;
        setPending(false);
      }
    };

    operation.signal.addEventListener('abort', release, { once: true });

    const accept = () => {
      if (owner.current !== operation || operation.signal.aborted || !selection.consume()) {
        return false;
      }

      release();

      return true;
    };

    return { operation, release, accept };
  }, []);

  const cancel = useCallback(() => owner.current?.abort(), []);

  const isPending = useCallback(() => owner.current !== null, []);

  return { pending, reserve, cancel, isPending };
}
