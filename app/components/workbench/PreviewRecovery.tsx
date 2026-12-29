import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ButtonHTMLAttributes,
  type Dispatch,
  type SetStateAction,
  type ReactNode,
} from 'react';
import { useProjectViewerLabel } from '~/components/project-ide/ProjectViewerShell';
import { previewRecoveryCopy } from '~/lib/i18n/catalogs/preview-recovery';

interface FramePort {
  projectId?: string;
  port?: number;
}

const FramePorts = createContext<FramePort[]>([]);
const TrackPorts = createContext<Dispatch<SetStateAction<FramePort[]>> | undefined>(undefined);

// Report actual mounted selections only. The badge must never write back to a frame.
export function useReportPreviewPort(projectId?: string, port?: number) {
  const track = useContext(TrackPorts);
  useEffect(() => {
    const entry = { projectId, port };
    track?.((current) => [...current, entry]);

    return () => track?.((current) => current.filter((item) => item !== entry));
  }, [projectId, port, track]);
}

export function usePreviewFramePorts() {
  return useContext(FramePorts);
}

const PreviousFailure = createContext<(() => void) | undefined>(undefined);

const LocalFrames = createContext(false);
const TrackLocalFrames = createContext<Dispatch<SetStateAction<number>> | undefined>(undefined);

// Report the mounted frame type only. It cannot establish the build, revision or server status.
export function LocalPreviewFrame() {
  const track = useContext(TrackLocalFrames);
  useEffect(() => {
    track?.((count) => count + 1);
    return () => track?.((count) => count - 1);
  }, [track]);

  return null;
}

export function PreviewStatusButton({
  language,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { language: string }) {
  const local = useContext(LocalFrames);
  const copy = previewRecoveryCopy(language);

  if (!local) {
    return <button {...props}>{children}</button>;
  }

  return (
    <button {...props} aria-label={copy.local} title={copy.localHint}>
      <span className="i-ph:monitor-play" aria-hidden />
      <span className="bolt-project-statusbar-label">{copy.local}</span>
    </button>
  );
}

interface ProviderProps {
  scope?: string;
  state: { listen: (callback: (value: { status: string }) => void) => () => void };
  children: ReactNode;
}

/** Observe every transition, including error → running in one React batch, before any frame mounts. */
export function PreviewRecoveryProvider({ scope, state, children }: ProviderProps) {
  const [ports, trackPorts] = useState<FramePort[]>([]);
  const [localFrames, track] = useState(0);
  const [failedScope, setFailedScope] = useState<string>();

  useEffect(() => {
    setFailedScope(undefined);

    if (!scope) {
      return undefined;
    }

    return state.listen(({ status }) => {
      if (status === 'error') {
        setFailedScope(scope);
      } else if (status === 'stopping') {
        setFailedScope(undefined);
      }
    });
  }, [scope, state]);

  const dismiss = scope && failedScope === scope ? () => setFailedScope(undefined) : undefined;

  return (
    <PreviousFailure.Provider value={dismiss}>
      <TrackLocalFrames.Provider value={track}>
        <TrackPorts.Provider value={trackPorts}>
          <FramePorts.Provider value={ports}>
            <LocalFrames.Provider value={localFrames > 0}>{children}</LocalFrames.Provider>
          </FramePorts.Provider>
        </TrackPorts.Provider>
      </TrackLocalFrames.Provider>
    </PreviousFailure.Provider>
  );
}

export function PreviousPreviewFailure({ language, onRetry }: { language: string; onRetry: () => void }) {
  const dismiss = useContext(PreviousFailure);
  const copy = previewRecoveryCopy(language);

  if (!dismiss) {
    return null;
  }

  return (
    <div
      role="alert"
      data-testid="previous-preview-failure"
      className="flex shrink-0 flex-wrap items-center gap-2 border-b border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 px-3 py-2 text-sm text-bolt-elements-textPrimary"
    >
      <p className="min-w-[12rem] flex-1">{copy.failed}</p>
      <button
        type="button"
        className="min-h-[44px] rounded border border-bolt-elements-borderColor px-3"
        onClick={onRetry}
      >
        {copy.retry}
      </button>
      <button type="button" className="min-h-[44px] min-w-[44px] rounded" aria-label={copy.dismiss} onClick={dismiss}>
        <span aria-hidden className="text-xl">
          ×
        </span>
      </button>
    </div>
  );
}

interface LandingProps {
  language: string;
  status: string;
  available: boolean;
  awaitingFiles?: boolean;
  onPreview: () => void;
  onCode: () => void;
}

export function PreviewLanding({ language, status, available, awaitingFiles, onPreview, onCode }: LandingProps) {
  const viewer = useProjectViewerLabel();
  const priorFailure = useContext(PreviousFailure);
  const copy = previewRecoveryCopy(language);
  const failed = status === 'error' || Boolean(priorFailure);
  const busy = status === 'starting' || status === 'stopping';
  const pending = status === 'stopping' ? copy.stopping : copy.starting;
  const message = failed ? copy.failed : busy ? pending : available ? copy.available : copy.idle;

  return (
    <section
      data-testid="preview-landing"
      className="flex h-full w-full flex-col items-center justify-center gap-3 overflow-auto p-5 text-center text-bolt-elements-textPrimary"
    >
      <span aria-hidden className={failed ? 'i-ph:warning-circle text-3xl' : 'i-ph:monitor text-3xl'} />
      <h2 className="text-lg font-semibold">{copy.heading}</h2>
      <p role={failed ? 'alert' : 'status'} className="max-w-sm text-sm">
        {viewer && !available ? viewer : awaitingFiles ? copy.awaitingFiles : message}
      </p>
      <div className="flex flex-wrap justify-center gap-2">
        {!awaitingFiles && (!viewer || available) && (
          <button
            className="min-h-[44px] rounded-lg border border-bolt-elements-borderColor px-4 font-medium"
            type="button"
            disabled={busy && !available}
            onClick={onPreview}
          >
            {available ? copy.open : failed ? copy.retry : copy.run}
          </button>
        )}
        <button className="min-h-[44px] rounded-lg px-4 underline" type="button" onClick={onCode}>
          {copy.code}
        </button>
      </div>
    </section>
  );
}
