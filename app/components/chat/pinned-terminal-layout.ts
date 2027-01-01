// Store the requested size. The host limits the rendered drawer independently.
export function clampTerminalHeight(height: number) {
  return Number.isFinite(height) ? Math.min(720, Math.max(120, Math.round(height))) : 420;
}

// CSS max-height can force the visible drawer below the saved minimum.
export function terminalVisibleHeight(requested: number, hostHeight: number) {
  return Math.min(clampTerminalHeight(requested), Math.floor(hostHeight * 0.4));
}

export function terminalDragHeight(requested: number, hostHeight: number) {
  return Math.max(120, terminalVisibleHeight(requested, hostHeight));
}
