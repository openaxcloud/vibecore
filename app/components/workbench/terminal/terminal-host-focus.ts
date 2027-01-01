/*
 * A keyboard click has detail zero, including when the menu has already
 * redirected focus to its trigger. Let the host commit before resolving the target.
 */
export function restoreTerminalHostFocus(detail: number, target: () => HTMLElement | null | undefined) {
  if (detail !== 0) {
    return;
  }

  requestAnimationFrame(() => {
    if (document.activeElement === document.body) {
      target()?.focus({ preventScroll: true });
    }
  });
}
