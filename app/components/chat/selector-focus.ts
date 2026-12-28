// Keyboard selection removes the focused menu item before React marks the destination tab active.
export function focusSelectedTab(root: HTMLElement | null, destination: 'agent' | 'preview' | 'desktop-preview') {
  if (!root) {
    return;
  }

  const selector =
    destination === 'desktop-preview'
      ? '[role="tab"][data-panel="preview"][aria-selected="true"]'
      : `[data-testid="tab-${destination}"][aria-current="page"]`;

  requestAnimationFrame(() => {
    if (root.isConnected && document.activeElement === document.body) {
      root.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
    }
  });
}
