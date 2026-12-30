import { useEffect, useRef, type MouseEvent } from 'react';

/**
 * Disabled action buttons lose keyboard focus in Chromium. Restore it only
 * when the user hasn't moved elsewhere while waiting for the response.
 */
export function usePanelActionFocus(busy: boolean) {
  const origin = useRef<{ button: HTMLButtonElement; region: HTMLElement } | undefined>(undefined);

  useEffect(() => {
    if (busy || !origin.current) {
      return;
    }

    const { button, region } = origin.current;
    origin.current = undefined;

    if (region.isConnected && document.activeElement === document.body) {
      if (region.contains(button) && !button.disabled) {
        button.focus({ preventScroll: true });
      }

      if (document.activeElement === document.body) {
        region.focus({ preventScroll: true });
      }
    }
  }, [busy]);

  return (event: MouseEvent<HTMLElement>) => {
    const button = event.target instanceof Element ? event.target.closest('button') : null;
    origin.current = button && button === document.activeElement ? { button, region: event.currentTarget } : undefined;
  };
}
