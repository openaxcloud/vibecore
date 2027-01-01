import { useDesktopEditorComposing } from '@vibecore/editor';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';

const useBrowserLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;
const fileRowSelector = 'button.bolt-file-tree-node';
const rowPath = (row: HTMLElement) => row.getAttribute('title') ?? row.dataset.vcTitleStash;

/** Finish native composition before replacing the interactive startup shell. */
export function useEditorCompositionHandoff(ready: boolean) {
  const composing = useDesktopEditorComposing();
  const [activated, setActivated] = useState(() => ready && !composing);
  const [pointerActive, setPointerActive] = useState(false);
  const pointers = useRef(new Set<number>());
  const fileFocus = useRef<{ node: HTMLElement; path: string; name: string; url: string }>();

  const tabFocus = useRef<{ node: HTMLElement; pane: string; id: string; button?: 'close' | 'pin'; url: string }>();

  useBrowserLayoutEffect(() => {
    const tab = tabFocus.current;
    tabFocus.current = undefined;

    if (
      activated &&
      tab &&
      !tab.node.isConnected &&
      tab.url === window.location.href &&
      document.activeElement === document.body
    ) {
      const matches = [...document.querySelectorAll<HTMLElement>('[role="tab"][data-tab-id]')].filter(
        (item) =>
          item.dataset.tabId === tab.id &&
          item.closest<HTMLElement>('[data-pane-strip]')?.dataset.paneStrip === tab.pane,
      );

      if (matches.length === 1) {
        const target = tab.button
          ? matches[0].querySelector<HTMLButtonElement>(`button.bolt-project-tab-${tab.button}`)
          : matches[0];

        if (target?.getClientRects().length) {
          target.focus({ preventScroll: true });
        }
      }
    }

    const previous = fileFocus.current;
    fileFocus.current = undefined;

    if (!activated || !previous || previous.node.isConnected || previous.url !== window.location.href) {
      return;
    }

    const active = document.activeElement;

    // Respect focus deliberately assigned by the new shell or another control.
    if (active && active !== document.body && active.isConnected) {
      return;
    }

    const candidates = [...document.querySelectorAll<HTMLButtonElement>(fileRowSelector)].filter((row) => {
      const visibility = getComputedStyle(row).visibility;
      return (
        !row.disabled &&
        row.getClientRects().length > 0 &&
        visibility !== 'hidden' &&
        visibility !== 'collapse' &&
        rowPath(row) === previous.path &&
        row.querySelector('.bolt-file-tree-name')?.textContent === previous.name
      );
    });

    // Restore only an unambiguous identity during this commit, never replay Enter.
    if (candidates.length === 1) {
      candidates[0].focus({ preventScroll: true });
    }
  }, [activated]);

  useEffect(() => {
    if (activated) {
      return undefined;
    }

    let releaseTimer: ReturnType<typeof setTimeout> | undefined;

    const begin = (event: PointerEvent) => {
      clearTimeout(releaseTimer);
      pointers.current.add(event.pointerId);
      setPointerActive(true);
    };
    const finish = (event?: PointerEvent) => {
      if (event) {
        pointers.current.delete(event.pointerId);
      } else {
        pointers.current.clear();
      }

      // Let the target's click handler complete before replacing its shell.
      clearTimeout(releaseTimer);
      releaseTimer = setTimeout(() => setPointerActive(pointers.current.size > 0), 0);
    };

    const blur = () => finish();

    document.addEventListener('pointerdown', begin, true);
    document.addEventListener('pointerup', finish, true);
    document.addEventListener('pointercancel', finish, true);
    window.addEventListener('blur', blur);

    return () => {
      clearTimeout(releaseTimer);
      document.removeEventListener('pointerdown', begin, true);
      document.removeEventListener('pointerup', finish, true);
      document.removeEventListener('pointercancel', finish, true);
      window.removeEventListener('blur', blur);
    };
  }, [activated]);

  useEffect(() => {
    if (!ready || activated || composing || pointerActive) {
      return undefined;
    }

    // A task boundary lets the final native input and its model update finish.
    let focusedEditor: HTMLElement | undefined;
    let timer: ReturnType<typeof setTimeout>;

    const resume = () => {
      timer = setTimeout(activate, 0);
    };

    function activate() {
      const node = document.activeElement;

      /*
       * CodeMirror cannot receive keystrokes during a shell replacement. Keep this
       * instance until focus leaves it, even when history finishes mid-keystroke.
       */
      if (
        node instanceof HTMLElement &&
        node.matches(
          '[data-mobile-panel="editor"] [data-testid="mobile-workbench-keepalive"] .cm-content[contenteditable=true]',
        )
      ) {
        focusedEditor = node;
        node.addEventListener('blur', resume, { once: true });

        return;
      }

      if (node instanceof HTMLElement && node.matches(fileRowSelector)) {
        const path = rowPath(node);
        const name = node.querySelector('.bolt-file-tree-name')?.textContent;

        if (path && name) {
          fileFocus.current = { node, path, name, url: window.location.href };
        }
      }

      if (
        node instanceof HTMLElement &&
        node.matches('[role="tab"], button.bolt-project-tab-close, button.bolt-project-tab-pin')
      ) {
        const owningTab = node.closest<HTMLElement>('[role="tab"][data-tab-id]');
        const pane = owningTab?.closest<HTMLElement>('[data-pane-strip]')?.dataset.paneStrip;
        const id = owningTab?.dataset.tabId;

        if (pane && id) {
          const button = node === owningTab ? undefined : node.matches('button.bolt-project-tab-pin') ? 'pin' : 'close';
          tabFocus.current = { node, pane, id, button, url: window.location.href };
        }
      }

      /*
       * Commit the mobile handoff in this task. Otherwise a concurrent render
       * can yield after the focus check, then remove a newly focused editor.
       */
      if (document.querySelector('[data-mobile-panel="editor"] [data-testid="mobile-workbench-keepalive"]')) {
        flushSync(() => setActivated(true));
      } else {
        setActivated(true);
      }
    }

    resume();

    return () => {
      clearTimeout(timer);
      focusedEditor?.removeEventListener('blur', resume);
    };
  }, [ready, activated, composing, pointerActive]);

  // Once active, a later composition must never return ChatImpl to its fallback.
  return ready && activated;
}
