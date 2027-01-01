import { useTranslation } from 'react-i18next';
import { PreviewStatusButton, usePreviewFramePorts } from './PreviewRecovery';
import { devServerStatusText } from '~/components/chat/dev-server-status';
import type { PreviewInfo } from '~/lib/stores/previews';

interface Props {
  projectId?: string;
  language: string;
  previews: Array<PreviewInfo & { projectId?: string }>;
  stopped: boolean;
  workspaceError?: string;
  workspaceLoading: boolean;
  previewServerState: { status: string; error?: string };
  workspaceStatus?: string | null;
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
  workspaceStatus,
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

  // A running workspace alone says nothing about the preview process.
  const workspace = workspaceStatus?.toLowerCase();

  function previewStatus() {
    if (stopped) {
      return 'stopped';
    }

    if (workspaceError) {
      return 'error';
    }

    if (active) {
      return 'running';
    }

    if (workspace === 'failed' || workspace === 'error') {
      return 'error';
    }

    switch (previewServerState.status) {
      case 'error':
        return 'blocked';
      case 'static':
        return 'static';
      case 'stopping':
        return 'stopping';
      case 'starting':
        return 'starting';
    }

    if (workspaceLoading || workspace === 'starting' || workspace === 'booting') {
      return 'starting';
    }

    return workspace === 'stopped' ? 'stopped' : 'unknown';
  }

  const status = previewStatus();

  function describePort() {
    if (active) {
      return [t('baseChatAst.port.number', { port: active.port }), String(active.port)];
    }

    if (status === 'stopped') {
      return [t('baseChatAst.port.none'), t('baseChatAst.port.compactNone')];
    }

    if (status === 'error') {
      return [t('baseChatAst.port.unavailable'), t('baseChatAst.port.compactUnavailable')];
    }

    if (!workspaceLoading && !candidate && scoped.length > 1) {
      return [t('baseChatAst.port.choose'), t('baseChatAst.port.choose')];
    }

    if (scoped.length || status === 'starting') {
      return [t('baseChatAst.port.detecting'), t('baseChatAst.port.compactDetecting')];
    }

    if (status === 'static') {
      return [t('baseChatAst.port.static'), t('baseChatAst.port.compactStatic')];
    }

    return [t('baseChatAst.port.none'), t('baseChatAst.port.compactNone')];
  }

  const [runtimePortSummary, runtimePortCompactSummary] = describePort();

  const label = t('baseChatAst.preview.openStatus', {
    status: t(`baseChatAst.status.${status}`),
    port: runtimePortSummary,
  });
  const runtimeDevServerSummary =
    status === 'unknown'
      ? t('baseChatAst.dev.unknown')
      : devServerStatusText(t, {
          previews: active ? [active] : [],
          workspaceLoading: status === 'starting',
          workspaceError: status === 'error' ? workspaceError : undefined,

          // Keep the failure reason, never infer a port from a launch command.
          previewServerState: {
            status: status === 'blocked' || status === 'error' ? 'error' : status,
            error: previewServerState.error,
          },
        });

  return (
    <PreviewStatusButton
      language={language}
      type="button"
      className="bolt-project-statusbar-pill bolt-project-statusbar-runtime"
      aria-label={label}
      onClick={onClick}
      title={`${label} | ${runtimeDevServerSummary}`}
    >
      <span className="i-ph:monitor-play" aria-hidden />
      <span className="bolt-project-statusbar-label">{t('chat.copy.preview_f1fbb2b4')}</span>
      <span className="bolt-project-statusbar-muted">{runtimePortCompactSummary}</span>
      <span className="bolt-project-statusbar-muted bolt-project-statusbar-optional">{runtimeDevServerSummary}</span>
    </PreviewStatusButton>
  );
}
