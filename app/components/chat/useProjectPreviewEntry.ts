import { useEffect, useRef } from 'react';

interface PreviewEntry {
  scope: string;
  ready: boolean;
  explicit: boolean;
  pristine: boolean;
  available: boolean;
}

/** Opening a tab does not attest a build. Yield permanently to user navigation or editing. */
export function useProjectPreviewEntry(
  { scope, ready, explicit, pristine, available }: PreviewEntry,
  open: () => void,
) {
  const handled = useRef<string>();

  useEffect(() => {
    const cancel = () => {
      handled.current = scope;
    };
    document.addEventListener('pointerdown', cancel, true);
    document.addEventListener('keydown', cancel, true);

    return () => {
      document.removeEventListener('pointerdown', cancel, true);
      document.removeEventListener('keydown', cancel, true);
    };
  }, [scope]);

  useEffect(() => {
    if (handled.current === scope) {
      return;
    }

    if (explicit || (ready && !pristine)) {
      handled.current = scope;
      return;
    }

    if (ready && available) {
      handled.current = scope;
      open();
    }
  }, [scope, ready, explicit, pristine, available, open]);
}
