import { useStore } from '@nanostores/react';
import { Play, Square } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { getProjectIdeCopy } from '~/lib/i18n/catalogs/project-ide';
import { getWorkbenchSurfaceCopy } from '~/lib/i18n/catalogs/workbench-surface';
import { isCompactPreviewRunActive, resolveCompactPreviewRunState } from '~/lib/runtime/preview-run-state';
import { workbenchStore, type PreviewServerState } from '~/lib/stores/workbench';

type Failure = { snapshot: PreviewServerState; action: 'start' | 'stop' };

export function DesktopPreviewRunButton({ language, runtimeRunning }: { language: string; runtimeRunning: boolean }) {
  const copy = getProjectIdeCopy(language);
  const surface = getWorkbenchSurfaceCopy(language);
  const snapshot = useStore(workbenchStore.previewServerState);
  const previewStoppedByUser = useStore(workbenchStore.previewStoppedByUser);

  const state = resolveCompactPreviewRunState({
    previewStoppedByUser,
    previewServerStatus: snapshot.status,
    runtimeRunning,
  });

  const active = isCompactPreviewRunActive(state);
  const busy = state === 'starting' || state === 'stopping';
  const statusId = useId();
  const attempt = useRef(0);
  const [failure, setFailure] = useState<Failure | null>(null);

  // A rejected command can precede any store update. Never carry its message into a later snapshot.
  const failedAction = failure?.snapshot === snapshot ? failure.action : undefined;
  const retry = state === 'error' || (failedAction === 'start' && state === 'idle');

  const message =
    failedAction === 'stop' || (!failedAction && state === 'error' && previewStoppedByUser)
      ? surface['workbenchSurface.preview.stopFailed']
      : retry
        ? surface['workbenchSurface.preview.startFailed']
        : undefined;
  const label = retry
    ? surface['workbenchSurface.run.retryAria']
    : state === 'stopping'
      ? surface['workbenchSurface.run.stoppingAria']
      : active
        ? copy['projectIde.stopPreview']
        : copy['projectIde.run'];

  const Icon = active ? Square : Play;

  async function toggle() {
    const current = ++attempt.current;
    setFailure(null);

    try {
      if (active) {
        await workbenchStore.stopPreviewServer({ raison: 'utilisateur' });
      } else {
        window.dispatchEvent(new CustomEvent('vibecore:open-project-ide-panel', { detail: { panel: 'preview' } }));
        await workbenchStore.startPreviewServer({ intent: 'user' });
      }
    } catch {
      if (attempt.current === current) {
        setFailure({ snapshot: workbenchStore.previewServerState.get(), action: active ? 'stop' : 'start' });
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
        <span>
          {retry ? surface['workbenchSurface.run.retry'] : active ? copy['projectIde.stop'] : copy['projectIde.run']}
        </span>
      </button>
      <span id={statusId} role="status" className="sr-only">
        {message ?? (state === 'starting' ? surface['workbenchSurface.run.startingAria'] : busy ? label : undefined)}
      </span>
    </>
  );
}
