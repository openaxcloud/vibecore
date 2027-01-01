import {
  createContext,
  useCallback,
  useLayoutEffect,
  useRef,
  type MouseEventHandler,
  type ReactNode,
  type RefObject,
} from 'react';
import { restoreTerminalHostFocus } from './terminal-host-focus';

export const MobileTerminalClose = createContext<MouseEventHandler<HTMLButtonElement> | undefined>(undefined);

// Keep ownership in BaseChat across the lazy workbench without changing the frozen mobile tree.
export function MobileTerminalHost({
  activeTab,
  closeTab,
  dock,
  children,
}: {
  activeTab: string;
  closeTab: (id: string) => void;
  dock: RefObject<HTMLDivElement>;
  children: ReactNode;
}) {
  const pendingFocus = useRef(false);

  const close = useCallback<MouseEventHandler<HTMLButtonElement>>(
    (event) => {
      pendingFocus.current = event.detail === 0;
      closeTab('terminal');
    },
    [closeTab],
  );

  // The successor becomes active asynchronously, after the close event.
  useLayoutEffect(() => {
    if (activeTab !== 'terminal' && pendingFocus.current) {
      pendingFocus.current = false;
      restoreTerminalHostFocus(0, () => dock.current?.querySelector<HTMLElement>('[aria-current="page"]'));
    }
  }, [activeTab, dock]);

  return <MobileTerminalClose.Provider value={close}>{children}</MobileTerminalClose.Provider>;
}
