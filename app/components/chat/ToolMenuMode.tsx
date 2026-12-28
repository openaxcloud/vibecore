import { useCallback, useEffect, useLayoutEffect, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';

export const TOOL_MENU_KEY = 'vibecore:ide:tool-menu';

export function useToolMenuMode(defaultMode: string | undefined) {
  const fallback = defaultMode !== 'all';
  const [grouped, setGrouped] = useState(fallback);
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(TOOL_MENU_KEY);

      if (saved === 'grouped' || saved === 'all') {
        setGrouped(saved === 'grouped');
      }
    } catch {
      // Keep the configured default when storage is blocked.
    }
  }, []);

  const toggle = useCallback(() => {
    setGrouped(!grouped);

    try {
      window.localStorage.setItem(TOOL_MENU_KEY, grouped ? 'all' : 'grouped');
    } catch {
      // The in-memory selection still applies to every pane.
    }
  }, [grouped]);

  return { grouped, toggle };
}

type ModeProps = { grouped: boolean; toggle: () => void; label: string };

export function ToolMenuModeButton({ grouped, toggle, label }: ModeProps) {
  return (
    <button
      type="button"
      data-testid="ide-tool-menu-mode"
      data-mode={grouped ? 'grouped' : 'all'}
      onClick={toggle}
      style={{
        flexShrink: 0,
        minHeight: 44,
        padding: '0 12px',
        borderTop: '1px solid var(--vc-ide-border-subtle)',
        fontSize: 13,
        fontWeight: 600,
        color: 'var(--vc-ide-text-primary)',
      }}
    >
      {label}
    </button>
  );
}

/*
 * The sheet owns its search field and scroll area. Append a persistent footer
 * inside the existing dialog so it participates in the same keyboard focus loop.
 */
export function MobileToolMenuMode({ dialog, ...props }: ModeProps & { dialog: RefObject<HTMLElement | null> }) {
  const [host, setHost] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setHost(dialog.current), [dialog]);

  return host ? createPortal(<ToolMenuModeButton {...props} />, host) : null;
}
