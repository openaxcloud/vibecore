import { useTranslation } from 'react-i18next';
import { PreviewStatusButton, usePreviewFramePorts } from './PreviewRecovery';
import type { PreviewInfo } from '~/lib/stores/previews';

interface Props {
  projectId?: string;
  language: string;
  previews: Array<PreviewInfo & { projectId?: string }>;
  stopped: boolean;
  workspaceError?: string;
  workspaceLoading: boolean;
  previewServerState: { status: string };
  isRuntimeReallyRunning: boolean;
  runtimeStatusSummary: string;
  runtimeDevServerSummary: string;
  onClick: () => void;
}

export function PreviewRuntimeBadge({
  projectId,
  language,
  previews: runtimePreviews,
  stopped,
  workspaceError,
  workspaceLoading,
  previewServerState,
  isRuntimeReallyRunning,
  runtimeStatusSummary,
  runtimeDevServerSummary,
  onClick,
}: Props) {
  const { t } = useTranslation();
  const frames = usePreviewFramePorts();

  const scoped = runtimePreviews.filter(
    (preview) => preview.projectId === undefined || preview.projectId === projectId,
  );

  const mounted = frames.filter((frame) => frame.projectId === projectId);
  const chosen = mounted[0]?.port;

  const live = scoped.filter((preview) => preview.serving ?? preview.ready);

  const candidate = mounted.length
    ? mounted.every((frame) => frame.port === chosen) && scoped.find((preview) => preview.port === chosen)
    : live.length === 1
      ? live[0]
      : undefined;
  const active =
    !stopped && !workspaceError && !workspaceLoading && candidate && (candidate.serving ?? candidate.ready)
      ? candidate
      : undefined;

  function describePort() {
    if (active) {
      return [t('baseChatAst.port.number', { port: active.port }), String(active.port)];
    }

    if (stopped) {
      return [t('baseChatAst.port.none'), t('baseChatAst.port.compactNone')];
    }

    if (workspaceError) {
      return [t('baseChatAst.port.unavailable'), t('baseChatAst.port.compactUnavailable')];
    }

    if (!workspaceLoading && !candidate && scoped.length > 1) {
      return [t('baseChatAst.port.choose'), t('baseChatAst.port.choose')];
    }

    if (workspaceLoading || scoped.length || previewServerState.status === 'starting') {
      return [t('baseChatAst.port.detecting'), t('baseChatAst.port.compactDetecting')];
    }

    if (previewServerState.status === 'static') {
      return [t('baseChatAst.port.static'), t('baseChatAst.port.compactStatic')];
    }

    return [t('baseChatAst.port.none'), t('baseChatAst.port.compactNone')];
  }

  const [runtimePortSummary, runtimePortCompactSummary] = describePort();

  return (
    <PreviewStatusButton
      language={language}
      type="button"
      className="bolt-project-statusbar-pill bolt-project-statusbar-runtime"
      aria-label={
        stopped
          ? t('chat.copy.stoppedRuntime_94f5c638')
          : workspaceError
            ? t('chat.copy.crashedRuntime_28a31e36')
            : workspaceLoading
              ? t('chat.copy.buildingRuntime_054f1799')
              : active
                ? t('chat.copy.runningOnValue0_0f8bc1d7', { value0: runtimePortSummary })
                : isRuntimeReallyRunning
                  ? runtimePortSummary
                  : t('chat.copy.stoppedRuntime_94f5c638')
      }
      onClick={onClick}
      title={t('chat.copy.openPreviewValue0Value1Value2_a2664c5a', {
        value0: runtimeStatusSummary,
        value1: runtimePortSummary,
        value2: runtimeDevServerSummary,
      })}
    >
      <span className="i-ph:monitor-play" aria-hidden />
      <span className="bolt-project-statusbar-label">{t('chat.copy.preview_f1fbb2b4')}</span>
      <span className="bolt-project-statusbar-muted">{runtimePortCompactSummary}</span>
      <span className="bolt-project-statusbar-muted bolt-project-statusbar-optional">{runtimeDevServerSummary}</span>
    </PreviewStatusButton>
  );
}
