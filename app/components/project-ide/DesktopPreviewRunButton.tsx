import { useStore } from '@nanostores/react';
import { Play, Square } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { getProjectIdeCopy } from '~/lib/i18n/catalogs/project-ide';
import { getWorkbenchSurfaceCopy } from '~/lib/i18n/catalogs/workbench-surface';
import { isCompactPreviewRunActive, resolveCompactPreviewRunState } from '~/lib/runtime/preview-run-state';
import { workbenchStore, type PreviewServerState } from '~/lib/stores/workbench';

type Attempt = { snapshot: PreviewServerState; action: 'start' | 'stop' };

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
      ? surface['workbenchSurface.run.retryAria']
      : state === 'stopping'
        ? surface['workbenchSurface.run.stoppingAria']
        : active
          ? copy['projectIde.stopPreview']
          : text;

  const Icon = active ? Square : Play;

  async function toggle() {
    const action = active ? 'stop' : 'start';

    if (
      snapshot !== workbenchStore.previewServerState.get() ||
      (pending.current?.snapshot === snapshot && pending.current.action === action)
    ) {
      return;
    }

    const current = { snapshot, action } satisfies Attempt;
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
