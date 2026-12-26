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

/** Inspect inert markup only. Never run a second copy of the user's app as a probe. */
export function hasStandaloneBody(html: string | undefined) {
  if (!html?.trim()) {
    return false;
  }

  const template = document.createElement('template');
  template.innerHTML = html;

  const body = template.content;

  if (
    body.querySelector(
      'script[src], script[type="module"], base, iframe, object, embed, meta[http-equiv="refresh" i], link[rel="stylesheet"]',
    )
  ) {
    return false;
  }

  body.querySelectorAll('title,style,script,template,noscript,[hidden]').forEach((node) => node.remove());

  return Boolean(body.textContent?.trim() || body.querySelector('input,button,textarea,select,svg'));
}
