import type { PreviewInfo } from '~/lib/stores/previews';

// A saved list index can refer to another process after any reconnect.
export function previewPortIndex(previews: readonly PreviewInfo[], preferredPort?: number, manual = false) {
  const live = previews.filter((preview) => preview.serving ?? preview.ready);
  const preferred = previews.findIndex((preview) => preview.port === preferredPort);

  if (preferred !== -1 && (manual || !live.length || live.includes(previews[preferred]))) {
    return preferred;
  }

  if (live.length === 1) {
    return previews.indexOf(live[0]);
  }

  // Keep the existing startup and failure controls for a sole pending server.
  return previews.length === 1 ? 0 : -1;
}
