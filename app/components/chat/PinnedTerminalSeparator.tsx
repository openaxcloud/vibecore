import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { terminalDragHeight, terminalVisibleHeight } from './pinned-terminal-layout';

interface Props {
  label: string;
  height: number;
  onResize: (height: number) => void;
}

interface Drag {
  id: number;
  startY: number;
  startHeight: number;
  next?: number;
}

export function PinnedTerminalSeparator({ label, height, onResize }: Props) {
  const handle = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag>();
  const [available, setAvailable] = useState(Infinity);
  const [preview, setPreview] = useState<number>();

  function updatePreview(shell: HTMLElement, active: Drag, requested: number, available: number) {
    active.next = terminalDragHeight(requested, available);
    shell.style.setProperty('--project-terminal-height', active.next + 'px');
    setPreview(active.next);
  }

  useEffect(() => {
    const shell = handle.current?.parentElement;
    const host = shell?.parentElement;

    if (!shell || !host) {
      return undefined;
    }

    const measure = () => {
      const available = host.clientHeight;
      setAvailable(available);

      if (drag.current?.next !== undefined) {
        updatePreview(shell, drag.current, drag.current.next, available);
      }
    };

    measure();

    if (typeof ResizeObserver === 'undefined') {
      return undefined;
    }

    const observer = new ResizeObserver(measure);
    observer.observe(host);

    return () => observer.disconnect();
  }, []);

  const min = terminalVisibleHeight(0, available);
  const max = terminalVisibleHeight(720, available);
  const current = terminalVisibleHeight(preview ?? height, available);

  function finish(event: PointerEvent<HTMLDivElement>, commit: boolean) {
    const active = drag.current;

    if (!active || active.id !== event.pointerId) {
      return;
    }

    drag.current = undefined;

    // Pointer release can precede delivery of a pending ResizeObserver notification.
    const shell = event.currentTarget.parentElement;
    const latest = shell?.parentElement?.clientHeight ?? available;
    setAvailable(latest);
    setPreview(undefined);

    if (commit && active.next !== undefined && terminalVisibleHeight(720, latest) > terminalVisibleHeight(0, latest)) {
      const next = terminalDragHeight(active.next, latest);
      shell?.style.setProperty('--project-terminal-height', next + 'px');
      onResize(next);
    } else {
      shell?.style.setProperty('--project-terminal-height', height + 'px');
    }
  }

  return (
    <div
      ref={handle}
      className="bolt-project-terminal-resize-handle"
      role="separator"
      aria-orientation="horizontal"
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={current}
      tabIndex={0}
      onKeyDown={(event) => {
        if (drag.current || event.altKey || event.ctrlKey || event.metaKey) {
          return;
        }

        const sizes: Record<string, number> = { ArrowUp: current + 10, ArrowDown: current - 10, Home: min, End: max };

        if (!Object.hasOwn(sizes, event.key)) {
          return;
        }

        event.preventDefault();
        event.stopPropagation();

        if (min < max) {
          onResize(terminalDragHeight(sizes[event.key], available));
        }
      }}
      onPointerDown={(event) => {
        const shell = event.currentTarget.parentElement;

        if (!shell || drag.current || !event.isPrimary || event.button !== 0) {
          return;
        }

        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = {
          id: event.pointerId,
          startY: event.clientY,
          startHeight: shell.getBoundingClientRect().height,
        };
      }}
      onPointerMove={(event) => {
        const active = drag.current;

        if (!active || active.id !== event.pointerId) {
          return;
        }

        // Keep BaseChat renders and preference writes out of the drag loop.
        const shell = event.currentTarget.parentElement;

        if (shell?.parentElement) {
          const latest = shell.parentElement.clientHeight;
          setAvailable(latest);
          updatePreview(shell, active, active.startHeight + active.startY - event.clientY, latest);
        }
      }}
      onPointerUp={(event) => finish(event, true)}
      onPointerCancel={(event) => finish(event, false)}
      onLostPointerCapture={(event) => finish(event, false)}
    />
  );
}
