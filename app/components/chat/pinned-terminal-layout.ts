// Store the requested size. The host limits the rendered drawer independently.
export function clampTerminalHeight(height: number) {
  return Number.isFinite(height) ? Math.min(720, Math.max(120, Math.round(height))) : 420;
}

export function terminalDragHeight(requested: number, hostHeight: number) {
  return Math.min(clampTerminalHeight(requested), Math.max(120, Math.floor(hostHeight * 0.4)));
}
