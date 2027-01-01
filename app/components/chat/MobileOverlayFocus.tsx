import { DesktopEditorFocusProvider } from '@vibecore/editor';
import {
  createContext,
  useCallback,
  useContext,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from 'react';
import { SecurityScanSessionProvider } from './SecurityScanSession';
import { useLayoutHandoffEffect } from './ide-layout-handoff';

const regions = [
  'mobile-ide-header',
  'mobile-bottom-navigation',
  'mobile-tab-switcher',
  'tools-sheet',
  'mobile-more-menu-sheet',
  'mobile-agent-menu-sheet',
] as const;

const mobileFileRow = '[data-testid="mobile-files-panel"] button.bolt-file-tree-node';
const filePath = (row: HTMLElement) => row.getAttribute('title') ?? row.dataset.vcTitleStash;

type Control =
  | { region: 'mobile-files-panel'; path: string; url: string }
  | { region: (typeof regions)[number]; testId: string }
  | { region: 'ide-service-panel'; panel: string; testId: 'ide-service-panel' | 'settings-export' };
type FocusState = { tab?: TabFocus; opener: Control | null; pending: Control | null };

const Context = createContext<RefObject<FocusState> | null>(null);
const FileChoiceContext = createContext<{ current: boolean } | null>(null);
const TabSearchContext = createContext<[string, Dispatch<SetStateAction<string>>] | null>(null);

function ScopedProvider({ projectId, children }: { projectId: string; children: ReactNode }) {
  const state = useRef<FocusState>({ opener: null, pending: null });
  const search = useState('');
  const fileChosen = useRef(false);

  return (
    <Context.Provider value={state}>
      <TabSearchContext.Provider value={search}>
        <DesktopEditorFocusProvider>
          <FileChoiceContext.Provider value={fileChosen}>
            <SecurityScanSessionProvider projectId={projectId}>{children}</SecurityScanSessionProvider>
          </FileChoiceContext.Provider>
        </DesktopEditorFocusProvider>
      </TabSearchContext.Provider>
    </Context.Provider>
  );
}

/** A user choice outranks startup history across shells in this project, workspace and window. */
export function useExplicitFileChoice() {
  const shared = useContext(FileChoiceContext);
  const local = useRef(false);

  return shared ?? local;
}

/** Retain only the current interaction; existing close/open handlers still clear the query. */
export function useMobileTabSearchQuery() {
  const shared = useContext(TabSearchContext);
  const local = useState('');

  return shared ?? local;
}

/** Transient keyboard interaction survives loading shells, never a route scope change. */
export function MobileOverlayFocusProvider({
  projectId,
  workspaceId,
  windowId,
  children,
}: {
  projectId: string;
  workspaceId?: string;
  windowId: string;
  children: ReactNode;
}) {
  return (
    <ScopedProvider key={JSON.stringify([projectId, workspaceId, windowId])} projectId={projectId}>
      {children}
    </ScopedProvider>
  );
}

function describe(root: HTMLElement, element: Element | null): Control | null {
  if (!(element instanceof HTMLElement) || !root.contains(element)) {
    return null;
  }

  if (element.matches(mobileFileRow)) {
    const path = filePath(element);

    return path ? { region: 'mobile-files-panel', path, url: window.location.href } : null;
  }

  if (!element.dataset.testid) {
    return null;
  }

  const service = element.closest<HTMLElement>('.bolt-workbench-mobile-service [data-testid="ide-service-panel"]');
  const testId = element.dataset.testid;

  if (service?.dataset.panel && (service === element || testId === 'settings-export')) {
    return {
      region: 'ide-service-panel',
      panel: service.dataset.panel,
      testId: service === element ? 'ide-service-panel' : 'settings-export',
    };
  }

  const region = regions.find((id) => element.closest(`[data-testid="${id}"]`));

  return region ? { region, testId: element.dataset.testid } : null;
}

function find(root: HTMLElement, control: Control): HTMLElement | undefined {
  if (control.region === 'mobile-files-panel') {
    if (control.url !== window.location.href) {
      return undefined;
    }

    const matches = Array.from(root.querySelectorAll<HTMLButtonElement>(mobileFileRow)).filter(
      (row) =>
        filePath(row) === control.path &&
        !row.disabled &&
        row.getClientRects().length > 0 &&
        getComputedStyle(row).visibility === 'visible',
    );

    return matches.length === 1 ? matches[0] : undefined;
  }

  if (control.region === 'ide-service-panel') {
    const service = root.querySelector<HTMLElement>('.bolt-workbench-mobile-service [data-testid="ide-service-panel"]');

    if (service?.dataset.panel !== control.panel) {
      return undefined;
    }

    return control.testId === 'ide-service-panel'
      ? service
      : (service.querySelector<HTMLElement>('[data-testid="settings-export"]') ?? undefined);
  }

  return Array.from(root.querySelectorAll<HTMLElement>(`[data-testid="${control.region}"] [data-testid]`)).find(
    (element) => element.dataset.testid === control.testId,
  );
}

export function useMobileOverlayFocus(ready: boolean, mobile: boolean) {
  const shared = useContext(Context);
  const local = useRef<FocusState>({ opener: null, pending: null });
  const state = shared ?? local;
  const rootRef = useRef<HTMLDivElement>(null);

  useLayoutHandoffEffect(() => {
    const root = rootRef.current;

    return () => {
      if (root && state.current) {
        const active = document.activeElement;

        // An intermediate shell may not yet have rendered mobile controls.
        if (active !== document.body) {
          const pending = describe(root, active);
          state.current.pending = pending;

          /*
           * The route fallback can be replaced before Chat's history handoff exists.
           * A file row may transfer focus only within this commit, never on a later visit.
           */
          if (pending?.region === 'mobile-files-panel') {
            queueMicrotask(() => {
              if (state.current?.pending === pending) {
                state.current.pending = null;
              }
            });
          }
        }
      }
    };
  }, [state]);

  // Sheets are restored after hydration; retry on their render, not on a timer.
  useLayoutHandoffEffect(() => {
    const root = rootRef.current;
    const pending = state.current?.pending;

    if (!root || !pending) {
      return;
    }

    if (!mobile && window.innerWidth >= 1200) {
      state.current!.pending = null;
      return;
    }

    if (!ready) {
      return;
    }

    const active = document.activeElement;

    if (active && active !== document.body && active.isConnected) {
      state.current!.pending = null;
      return;
    }

    // Never replay a service handoff after Back or a different panel selection.
    if (
      pending.region === 'ide-service-panel' &&
      new URLSearchParams(window.location.search).get('panel') !== pending.panel
    ) {
      state.current!.pending = null;
      return;
    }

    const target = find(root, pending);

    if (target) {
      state.current!.pending = null;
      target.focus({ preventScroll: true });
    }
  });

  const rememberOpener = useCallback(
    (element: HTMLElement) => {
      const root = rootRef.current;

      if (root && state.current) {
        const control = describe(root, element);

        state.current.opener = control;
        state.current.pending = null;
      }
    },
    [state],
  );
  const restoreOpener = useCallback(() => {
    const root = rootRef.current;
    const opener = state.current?.opener;

    if (root && opener) {
      state.current!.pending = null;
      find(root, opener)?.focus({ preventScroll: true });
    }
  }, [state]);

  return { rootRef, rememberOpener, restoreOpener };
}

type TabFocus = {
  url: string;
  pane: string;
  panel: string;
  label: string;
  button: string | null;
};

/*
 * The loading shell and live IDE have different tab ids. Restore only the
 * selected URL tool in the same pane, never a file or another focused control.
 */
export function useDesktopTabHandoff(ref: RefObject<HTMLDivElement | null>) {
  const shared = useContext(Context);

  useLayoutHandoffEffect(() => {
    const strip = ref.current;
    const state = shared?.current;

    if (!strip || !state) {
      return undefined;
    }

    const pane = strip.dataset.paneStrip;
    const url = window.location.href;
    const panel = new URL(url).searchParams.get('panel');
    const pending = state.tab;

    if (pending && pending.pane === pane) {
      delete state.tab;

      if (
        window.innerWidth >= 1200 &&
        document.activeElement === document.body &&
        pending.url === window.location.href
      ) {
        const selected = strip.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');

        if (selected && selected.dataset.panel === pending.panel && selected.ariaLabel === pending.label) {
          const target =
            pending.button === null
              ? selected
              : Array.from(selected.querySelectorAll('button:enabled')).find(
                  (button) => button.ariaLabel === pending.button,
                );

          if (target instanceof HTMLElement && target.getClientRects().length) {
            target.focus({ preventScroll: true });
          }
        }
      }
    }

    return () => {
      const active = document.activeElement;
      const tab = active?.closest<HTMLElement>('[role="tab"][aria-selected="true"]');

      if (
        window.innerWidth < 1200 ||
        !pane ||
        !panel ||
        panel === 'editor' ||
        !tab?.ariaLabel ||
        tab.dataset.panel !== panel ||
        !strip.contains(tab) ||
        !active
      ) {
        return;
      }

      if (active !== tab && (!(active instanceof HTMLButtonElement) || !active.ariaLabel)) {
        return;
      }

      const handoff = {
        url,
        pane,
        panel,
        label: tab.ariaLabel,
        button: active === tab ? null : active.ariaLabel,
      };
      state.tab = handoff;

      // Never reclaim focus on a later interaction if the pane disappeared.
      queueMicrotask(() => {
        if (state.tab === handoff) {
          delete state.tab;
        }
      });
    };
  }, [shared, ref]);
}
