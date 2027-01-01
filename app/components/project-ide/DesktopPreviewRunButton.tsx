import { useStore } from '@nanostores/react';
import { Play, Square } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { getProjectIdeCopy } from '~/lib/i18n/catalogs/project-ide';
import { getWorkbenchSurfaceCopy } from '~/lib/i18n/catalogs/workbench-surface';
import { isCompactPreviewRunActive, resolveCompactPreviewRunState } from '~/lib/runtime/preview-run-state';
import { workbenchStore, type PreviewServerState } from '~/lib/stores/workbench';

type Attempt = { snapshot: PreviewServerState; action: 'start' | 'stop'; hadFocus: boolean };

type ButtonProps = { language: string; runtimeRunning: boolean };

export function DesktopPreviewRunButton({ projectId, ...props }: ButtonProps & { projectId: string }) {
  // Different projects can share the same idle snapshot while the workspace binds.
  return <ProjectPreviewButton key={projectId} {...props} />;
}

function ProjectPreviewButton({ language, runtimeRunning }: ButtonProps) {
  const copy = getProjectIdeCopy(language);
  const surface = getWorkbenchSurfaceCopy(language);
  const snapshot = useStore(workbenchStore.previewServerState);
  const previewStoppedByUser = useStore(workbenchStore.previewStoppedByUser);

  const state = resolveCompactPreviewRunState({
    previewStoppedByUser,
    previewServerStatus: snapshot.status,
    runtimeRunning,
  });

  const busy = state === 'starting' || state === 'stopping';
  const statusId = useId();
  const button = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const pending = useRef<Attempt | null>(null);
  const [failure, setFailure] = useState<Attempt | null>(null);

  // A store error survives remounts. A rejection without a store update belongs only to its original snapshot.
  const failedAction = failure?.snapshot === snapshot ? failure.action : undefined;
  const retryStop = failedAction === 'stop' || (state === 'error' && previewStoppedByUser);
  const retryRun = !retryStop && (state === 'error' || (failedAction === 'start' && state === 'idle'));
  const active = retryStop || isCompactPreviewRunActive(state);

  const message = retryStop
    ? surface['workbenchSurface.preview.stopFailed']
    : retryRun
      ? surface['workbenchSurface.preview.startFailed']
      : undefined;
  const text = retryStop
    ? copy['projectIde.retryStop']
    : retryRun
      ? surface['workbenchSurface.run.retry']
      : active
        ? copy['projectIde.stop']
        : copy['projectIde.run'];
  const label = retryStop
    ? text
    : retryRun
      ? copy['projectIde.retryRun']
      : state === 'stopping'
        ? surface['workbenchSurface.run.stoppingAria']
        : active
          ? copy['projectIde.stopPreview']
          : text;

  const Icon = active ? Square : Play;

  useEffect(() => {
    // Native disabling can send focus to the document. Only our own focused Stop may reclaim it.
    if (state === 'stopping') {
      const attempt = pending.current;
      restoreFocus.current = attempt?.action === 'stop' && attempt.hadFocus;

      if (!restoreFocus.current) {
        return undefined;
      }

      const cancel = () => {
        restoreFocus.current = false;
      };

      // Escape and scrolling can leave focus on the document even after the user moves on.
      const events = ['focusin', 'pointerdown', 'keydown', 'wheel'] as const;

      for (const event of events) {
        document.addEventListener(event, cancel, { capture: true, passive: true });
      }

      return () => {
        for (const event of events) {
          document.removeEventListener(event, cancel, true);
        }
      };
    }

    if (restoreFocus.current && retryStop && document.activeElement === document.body) {
      button.current?.focus({ preventScroll: true });
    }

    restoreFocus.current = false;

    return undefined;
  }, [state, retryStop]);

  async function toggle() {
    const action = active ? 'stop' : 'start';

    if (
      snapshot !== workbenchStore.previewServerState.get() ||
      (pending.current?.snapshot === snapshot && pending.current.action === action)
    ) {
      return;
    }

    const current = { snapshot, action, hadFocus: document.activeElement === button.current } satisfies Attempt;
    pending.current = current;

    if (!retryStop) {
      setFailure(null);
    }

    try {
      if (active) {
        await workbenchStore.stopPreviewServer({ raison: 'utilisateur' });
      } else {
        window.dispatchEvent(new CustomEvent('vibecore:open-project-ide-panel', { detail: { panel: 'preview' } }));
        await workbenchStore.startPreviewServer({ intent: 'user' });
      }
    } catch {
      if (pending.current === current && workbenchStore.previewServerState.get() === snapshot) {
        setFailure(current);
      }
    } finally {
      if (pending.current === current) {
        pending.current = null;
      }
    }
  }

  return (
    <>
      <button
        ref={button}
        type="button"
        data-testid="button-run-stop"
        aria-label={label}
        aria-busy={busy || undefined}
        aria-pressed={active}
        aria-describedby={message ? statusId : undefined}
        title={message ?? label}
        disabled={state === 'stopping'}
        data-preview-state={state}
        className={active ? 'bolt-project-run-button is-running' : 'bolt-project-run-button'}
        onClick={() => void toggle()}
      >
        <Icon className="h-3 w-3 fill-current" aria-hidden />
        <span>{text}</span>
      </button>
      <span id={statusId} role="status" className="sr-only">
        {message ?? (state === 'starting' ? surface['workbenchSurface.run.startingAria'] : busy ? label : undefined)}
      </span>
    </>
  );
}
