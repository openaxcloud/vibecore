import { useEffect, useState } from 'react';

const IDE_SHELL = '.bolt-project-ide-shell, .bolt-responsive-ide';
const AGENT_PANEL = '.bolt-project-agent-panel';

const TOAST_LIST = '.Toastify__toast-container.vc-ide-compact-toasts';
const OBSTACLES = '[role="alert"], nav';
const LAYOUT_NODES = `${IDE_SHELL}, ${AGENT_PANEL}, ${TOAST_LIST}, ${OBSTACLES}`;

/** Scope notifications to an actually mounted IDE, including legacy chat routes. */
export function useIdeToastLayout() {
  const [compact, setCompact] = useState(false);

  useEffect(() => {
    const viewport = window.matchMedia('(max-width: 1023px)');

    let observed: Element[] = [];
    let list: HTMLElement | null = null;

    const visual = window.visualViewport;

    const resetList = () => {
      list?.style.removeProperty('margin-top');
      list?.style.removeProperty('max-height');
      list?.style.removeProperty('pointer-events');
    };

    const geometry = new ResizeObserver(() => update());
    const propertyNames = ['--vc-ide-toast-left', '--vc-ide-toast-width', '--vc-ide-toast-top'];
    const clearGeometry = () => propertyNames.forEach((name) => document.documentElement.style.removeProperty(name));

    const update = () => {
      const shell = document.querySelector(IDE_SHELL);
      const panel = shell?.querySelector(AGENT_PANEL) ?? null;

      const nextList = document.querySelector<HTMLElement>(TOAST_LIST);
      const obstacles = shell && nextList ? Array.from(shell.querySelectorAll(OBSTACLES)) : [];
      const nodes = [shell, panel, nextList, ...obstacles].filter((node): node is Element => node !== null);

      if (nodes.length !== observed.length || nodes.some((node, index) => node !== observed[index])) {
        resetList();
        list = nextList;
        geometry.disconnect();
        nodes.forEach((node) => geometry.observe(node));
        observed = nodes;
      }

      const box = panel?.getBoundingClientRect();
      const left = Math.max(8, box ? box.left + 8 : 8);
      const availableWidth = box ? Math.min(box.right - 8, window.innerWidth - 8) - left : 0;

      const visiblePanel =
        box && availableWidth >= 80 && box.height > 0 && box.bottom > 0 && box.top < window.innerHeight;
      setCompact(Boolean(shell));
      clearGeometry();

      if (!viewport.matches && visiblePanel) {
        document.documentElement.style.setProperty('--vc-ide-toast-left', `${left}px`);
        document.documentElement.style.setProperty('--vc-ide-toast-width', `${Math.min(380, availableWidth)}px`);
        document.documentElement.style.setProperty(
          '--vc-ide-toast-top',
          `${Math.max(60, Math.min(box.top + 8, window.innerHeight - 240))}px`,
        );
      }

      if (list) {
        const rect = list.getBoundingClientRect();
        const origin = rect.top - (parseFloat(list.style.marginTop) || 0);
        const visibleTop = visual?.offsetTop ?? 0;
        const bottom = Math.min(window.innerHeight, visibleTop + (visual?.height ?? window.innerHeight));
        const minimum = 56; // One compact notification, including its 44px close button.
        const gap = 8;
        const desired = Math.min(list.scrollHeight, 240, window.innerHeight * 0.32);

        const bounds = obstacles
          .map((node) => node.getBoundingClientRect())
          .filter((box) => box.height > 0 && box.right > rect.left && box.left < rect.right)
          .sort((a, b) => a.top - b.top);

        let start = Math.max(origin, visibleTop + gap);
        let end = bottom;

        for (const box of bounds) {
          if (box.bottom <= start || box.top >= bottom) {
            continue;
          }

          if (box.top - start >= minimum + gap) {
            end = box.top;
            break;
          }

          start = box.bottom + gap;
        }

        // Limit unavoidable overlap to one scrollable row with an intact close target.
        const available = Math.floor(end - gap - start);
        const limit = Math.max(minimum, available);

        list.style.marginTop = available >= minimum && start > origin ? `${start - origin}px` : '';
        list.style.maxHeight = limit < desired ? `${limit}px` : '';

        // The normal pass-through list cannot receive scroll gestures between buttons.
        list.style.pointerEvents = list.scrollHeight > list.clientHeight ? 'auto' : '';
      }
    };

    const observer = new MutationObserver((changes) => {
      // Ignore streamed text changes unrelated to layout.
      if (
        changes.some((change) =>
          [...change.addedNodes, ...change.removedNodes].some(
            (node) => node instanceof Element && (node.matches(LAYOUT_NODES) || node.querySelector(LAYOUT_NODES)),
          ),
        )
      ) {
        update();
      }
    });

    update();
    viewport.addEventListener('change', update);
    visual?.addEventListener('resize', update);
    visual?.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    observer.observe(document.body, { childList: true, subtree: true });

    return () => {
      viewport.removeEventListener('change', update);
      visual?.removeEventListener('resize', update);
      visual?.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      geometry.disconnect();
      clearGeometry();
      observer.disconnect();
      resetList();
    };
  }, []);

  useEffect(() => {
    return compact ? installToastFocusRepair() : undefined;
  }, [compact]);

  return compact;
}

function installToastFocusRepair() {
  let frame = 0;

  const resizeObserver = new ResizeObserver(schedule);

  function repair() {
    frame = 0;

    const active = document.activeElement;

    if (!(active instanceof HTMLElement)) {
      return;
    }

    const list = active.closest('.Toastify__toast-container.vc-ide-compact-toasts');

    if (!(list instanceof HTMLElement) || !document.querySelector('.bolt-project-ide-shell, .bolt-responsive-ide')) {
      return;
    }

    const box = list.getBoundingClientRect();
    const target = active.getBoundingClientRect();
    const top = box.top + list.clientTop;
    const bottom = top + list.clientHeight;
    const delta = target.top < top ? target.top - top : target.bottom > bottom ? target.bottom - bottom : 0;

    if (delta) {
      /*
       * Browsers may quantize scrollTop: round toward the hidden edge so a
       * fractional remainder does not leave the focused control clipped.
       */
      const next = delta > 0 ? Math.ceil(list.scrollTop + delta) : Math.floor(list.scrollTop + delta);
      list.scrollTop = Math.max(0, Math.min(list.scrollHeight - list.clientHeight, next));
    }
  }

  function schedule() {
    if (!frame) {
      frame = requestAnimationFrame(repair);
    }
  }

  function focused() {
    resizeObserver.disconnect();

    const active = document.activeElement;
    const list = active instanceof Element && active.closest('.Toastify__toast-container');

    if (list instanceof HTMLElement) {
      resizeObserver.observe(list);
    }

    schedule();
  }
  window.addEventListener('resize', schedule);
  document.addEventListener('focusin', focused);
  focused();

  return () => {
    window.removeEventListener('resize', schedule);
    document.removeEventListener('focusin', focused);
    resizeObserver.disconnect();
    cancelAnimationFrame(frame);
  };
}
