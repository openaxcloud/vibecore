import { useStore } from '@nanostores/react';
import {
  Cloud,
  Database,
  ExternalLink,
  Globe,
  History,
  Lightbulb,
  MessageSquare,
  Pencil,
  Puzzle,
  Settings,
  Shield,
  Smartphone,
  Sparkles,
  UserPlus,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEventHandler,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'react-toastify';
import { Inspector, type ElementInfo } from './Inspector';
import { PortDropdown } from './PortDropdown';
import styles from './Preview.module.scss';
import { LocalPreviewFrame, PreviousPreviewFailure, useReportPreviewPort } from './PreviewRecovery';
import { ScreenshotSelector } from './ScreenshotSelector';
import { decisionDeRepointage } from './cadre-apercu-repointage';
import {
  currentPreviewAddress,
  evaluatePreviewReadyEdge,
  resolvePreviewAddress,
  type PreviewReadyEdgeState,
} from './preview-address';
import {
  beginPreviewFrameReload,
  decidePreviewLoadOutcome,
  shouldHoldPreviewLoadingOverlay,
  shouldReloadPreviewOnReadyEdge,
  shouldRunPreviewBootLoop,
  MAX_PREVIEW_BOOT_ATTEMPTS,
} from './preview-frame-recovery';
import { previewStartStatus } from './preview-start-status';
import { useAutomaticThumbnail } from './useAutomaticThumbnail';
import { EmptyState } from '~/components/ui/EmptyState';
import { IconButton } from '~/components/ui/IconButton';
import { ExpoQrModal } from '~/components/workbench/ExpoQrModal';
import { demarrageBloque, msDepuisLeDernierProgres } from '~/lib/ide/demarrage-bloque';
import { journalLisible, texteRuntimeLisible } from '~/lib/ide/runtime-log-line';
import { getProjectIdeMemory, saveProjectIdeMemory } from '~/lib/persistence/projectIdeMemory';
import { compactPreviewRunText } from '~/lib/runtime/preview-run-state';
import { workspaceEvents } from '~/lib/runtime/workspace-events';
import type { FileMap } from '~/lib/stores/files';
import {
  canKickDeadPreview,
  resolvePreviewBootOverlay,
  shouldKickReopenPreview,
  shouldLatchPreviewStartFailure,
  shouldReattachRunningPreview,
} from '~/lib/stores/preview-recovery';
import { expoUrlAtom } from '~/lib/stores/qrCodeStore';
import { workbenchStore } from '~/lib/stores/workbench';
import { captureAndUploadThumbnail } from '~/lib/thumbnail-capture';
import { WORK_DIR } from '~/utils/constants';
import { generateId } from '~/utils/fileUtils';

/*
 * F7 — resolve a preview-error `filename` (usually a full iframe URL such as
 * http://host/src/App.tsx?t=… or a Vite /@fs/ path) to a real workbench file
 * key so the console entry can jump straight to the source. Returns undefined
 * when no matching file is open, in which case the entry stays plain text.
 */
function resolvePreviewSourcePath(filename: string): string | undefined {
  let pathname = filename;

  try {
    pathname = new URL(filename).pathname;
  } catch {
    pathname = filename.split(/[?#]/)[0];
  }

  // Strip Vite-internal prefixes: /@fs/<abs> and /@id/<id>.
  pathname = pathname.replace(/^\/@fs/, '').replace(/^\/@id\//, '/');

  const stripped = pathname.replace(/^\/+/, '');

  if (!stripped) {
    return undefined;
  }

  const files = workbenchStore.files.get();
  const absolutePath = pathname.startsWith(WORK_DIR) ? pathname : `${WORK_DIR}/${stripped}`;

  if (files[absolutePath]?.type === 'file') {
    return absolutePath;
  }

  if (files[pathname]?.type === 'file') {
    return pathname;
  }

  return Object.keys(files).find(
    (candidate) => candidate.endsWith(`/${stripped}`) && files[candidate]?.type === 'file',
  );
}

/* Open a resolved source file in the editor at the reported 1-based line/column. */
function openPreviewSource(path: string, line: number, column?: number) {
  workbenchStore.setSelectedFile(path);
  workbenchStore.setCurrentDocumentScrollPosition({
    line: Math.max(0, line - 1),

    // CodeMirror treats scroll.column as a 0-based offset from the line start.
    column: column && column > 0 ? column - 1 : 0,
  });
  workbenchStore.currentView.set('code');
}

/*
 * F7 — a single `path:line[:col]` reference recovered from console/stack text.
 * `path` is exactly the substring that appeared before the line number (it may
 * be a workspace path, a leading-slash absolute path, or a full Vite iframe URL
 * with a `?t=` cache-busting query); resolution to a real workbench file is done
 * later by resolvePreviewSourcePath so the parser stays pure and unit-testable.
 */
export interface ConsoleSourceRef {
  path: string;
  line: number;
  column?: number;
}

export type ConsoleMessageSegment =
  | { type: 'text'; value: string }
  | { type: 'ref'; value: string; ref: ConsoleSourceRef };

/*
 * Restrict matches to real source extensions so stack-trace noise (host:port,
 * timestamps like 12:34:56, `example.com:443`) never masquerades as a file ref.
 * The optional `?query`/`#hash` after the extension covers Vite's transformed
 * URLs (…/src/App.tsx?t=1699999999:12:5).
 */
const CONSOLE_SOURCE_REF_REGEX =
  /([^\s()<>'"]+?\.(?:tsx?|jsx?|mjs|cjs|vue|svelte|astro|css|scss|sass|less|html?|json|mdx?|ya?ml)(?:[?#][^\s():]*)?):(\d+)(?::(\d+))?/gi;

/*
 * Split console/stack text into plain-text and `path:line[:col]` reference
 * segments. Pure: does not touch the workbench file map, so the render layer can
 * decide (per ref) whether the path resolves to an open file and only then wire
 * a clickable jump — an unresolved ref stays plain text (no dead link).
 */
export function parseConsoleSourceRefs(text: string): ConsoleMessageSegment[] {
  const segments: ConsoleMessageSegment[] = [];

  if (!text) {
    return segments;
  }

  CONSOLE_SOURCE_REF_REGEX.lastIndex = 0;

  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = CONSOLE_SOURCE_REF_REGEX.exec(text)) !== null) {
    const [raw, path, lineText, columnText] = match;

    if (match.index > lastIndex) {
      segments.push({ type: 'text', value: text.slice(lastIndex, match.index) });
    }

    segments.push({
      type: 'ref',
      value: raw,
      ref: {
        path,
        line: Number(lineText),
        column: columnText ? Number(columnText) : undefined,
      },
    });

    lastIndex = match.index + raw.length;

    // Guard against a zero-length match stalling the loop.
    if (CONSOLE_SOURCE_REF_REGEX.lastIndex === match.index) {
      CONSOLE_SOURCE_REF_REGEX.lastIndex += 1;
    }
  }

  if (lastIndex < text.length) {
    segments.push({ type: 'text', value: text.slice(lastIndex) });
  }

  return segments;
}

/*
 * Render console/stack text with each resolvable `path:line[:col]` ref turned
 * into a keyboard-activatable jump button (blue = action). Refs that don't map
 * to an open workbench file render as plain text.
 */
type Translate = (key: string, options?: Record<string, unknown>) => string;

function renderConsoleMessage(message: string, t: Translate): ReactNode {
  const segments = parseConsoleSourceRefs(message);

  if (segments.length <= 1 && segments[0]?.type !== 'ref') {
    return message;
  }

  return segments.map((segment, index) => {
    if (segment.type === 'text') {
      return <Fragment key={index}>{segment.value}</Fragment>;
    }

    const resolvedPath = resolvePreviewSourcePath(segment.ref.path);

    if (!resolvedPath) {
      return <Fragment key={index}>{segment.value}</Fragment>;
    }

    const { line, column } = segment.ref;
    const location = `${resolvedPath}:${line}${column ? `:${column}` : ''}`;

    return (
      <button
        key={index}
        type="button"
        className="bolt-preview-console-ref"
        onClick={() => openPreviewSource(resolvedPath, line, column)}
        title={t('idePanels.preview.openLocation', { location })}
        aria-label={t('idePanels.preview.openFileLine', { path: resolvedPath, line })}
      >
        {segment.value}
      </button>
    );
  });
}

type ResizeSide = 'left' | 'right' | null;
type PreviewDevice = 'desktop' | 'tablet' | 'mobile' | 'custom';
type PreviewLogTab = 'webview' | 'server';
type PreviewDevToolsTab = 'console' | 'network' | 'elements';
type SplashLayout = 'icon-hero' | 'two-column' | 'tips-carousel' | 'stat-highlight' | 'icon-grid';
type PreviewBootStepId = 'dependencies' | 'build' | 'server' | 'ready';

interface SplashSlide {
  layout: SplashLayout;
  icon?: LucideIcon;
  headline: string;
  subtitle: string;
  color: string;
  stats?: Array<{ label: string; value: string }>;
  gridItems?: Array<{ icon: LucideIcon; label: string }>;
}

interface PreviewProps {
  setSelectedElement?: (element: ElementInfo | null) => void;
  projectId?: string;
  autoStart?: boolean;
  previewDevice?: PreviewDevice;
  onPreviewDeviceChange?: (device: PreviewDevice) => void;
  onOpenLogsRight?: () => void;
  onOpenSourceFile?: (filePath: string) => void;
}

interface WindowSize {
  name: string;
  width: number;
  height: number;
  icon: string;
  hasFrame?: boolean;
  frameType?: 'mobile' | 'tablet' | 'laptop' | 'desktop';
}

function getPreviewBootSteps(t: Translate): Array<{ id: PreviewBootStepId; label: string; description: string }> {
  return [
    {
      id: 'dependencies',
      label: t('idePanels.preview.bootDependencies'),
      description: t('idePanels.preview.bootDependenciesBody'),
    },
    {
      id: 'build',
      label: t('idePanels.preview.bootBuild'),
      description: t('idePanels.preview.bootBuildBody'),
    },
    {
      id: 'server',
      label: t('idePanels.preview.bootServer'),
      description: t('idePanels.preview.bootServerBody'),
    },
    {
      id: 'ready',
      label: t('idePanels.preview.bootReady'),
      description: t('idePanels.preview.bootReadyBody'),
    },
  ];
}

/*
 * Whether to show the "Starting project workspace…" boot overlay. Critically it
 * must return FALSE on a failed workspace boot or preview run: when the provider
 * sets workspaceError it leaves workspaceStatus undefined (workspaceReady stays
 * false), which previously left the overlay spinning forever with no error and no
 * recovery. A failure renders the recoverable error UI instead.
 */
export function shouldShowStartupOverlay(input: {
  hasActivePreview: boolean;
  hasStaticPreview: boolean;
  autoStart: boolean;
  previewRunFailed: boolean;
  hasWorkspaceError: boolean;
  isStartingPreview: boolean;
  isRefreshingPorts: boolean;
  workspaceReady: boolean;
  previewStatus?: string;

  /**
   * BUG-PREVIEW-REMOUNT-001 — cette application a DÉJÀ rendu dans cet onglet.
   *
   * Avi, 09/09 : l'application s'affichait, il change d'onglet, il revient, et
   * l'écran de démarrage en quatre étapes recommence — « on va pas l'app fixe ».
   *
   * Le mécanisme n'est PAS un démontage (le keep-alive du Workbench tient
   * déjà) : c'est l'URL du cadre qui se perd un instant au retour. L'effet qui
   * la surveille repose alors `previewStatus` sur « Chargement de la webview… »,
   * et ce simple statut suffisait à faire revenir TOUT l'écran de démarrage.
   * D'où la capture : les trois premières étapes cochées, « Prêt » en attente,
   * et un rouet — sur une application qui tournait déjà.
   *
   * Une réadoption n'est pas un démarrage à froid. Quand l'espace de travail
   * est prêt et qu'aucun démarrage n'est en cours, on ne rejoue pas la séquence
   * d'installation : le squelette léger de réattachement s'en charge.
   */
  hasServedBefore?: boolean;
}): boolean {
  if (input.previewRunFailed || input.hasWorkspaceError) {
    return false;
  }

  if (input.hasServedBefore && !input.isStartingPreview && input.workspaceReady) {
    return false;
  }

  return Boolean(
    !input.hasActivePreview &&
      !input.hasStaticPreview &&
      input.autoStart &&
      (input.isStartingPreview || input.isRefreshingPorts || !input.workspaceReady || input.previewStatus),
  );
}

/*
 * Inspector message types that the Inspector component owns exclusively. The
 * Inspector applies offsetRect() to translate the iframe-local rect into page
 * coordinates and calls onElementSelect for these. Preview's own postMessage
 * handler must NOT react to them — doing so would store the raw, un-offset rect
 * and run the selection side-effects twice per event (last-writer-wins on the
 * wrong coordinates).
 */
const INSPECTOR_MESSAGE_TYPES_OWNED_BY_INSPECTOR = new Set(['INSPECTOR_CLICK', 'INSPECTOR_HOVER', 'INSPECTOR_LEAVE']);

/*
 * BUG-IDE-006 — cadence de relecture du silence de démarrage.
 *
 * Le seuil vit dans `~/lib/ide/demarrage-bloque` (3 min) ; ce battement ne sert
 * qu'à REGARDER l'horloge. Quinze secondes suffisent : la bascule se voit au
 * plus tard un quart de minute après le seuil, pour un rendu toutes les quinze
 * secondes le temps d'un démarrage — et zéro dès qu'un aperçu répond, puisque
 * l'intervalle est démonté avec l'écran.
 */
const BATTEMENT_DEMARRAGE_MS = 15_000;

/**
 * Whether Preview's own window `message` handler should process a given message
 * type. Inspector selection/hover events are owned solely by the Inspector
 * component (which offsets coordinates), so Preview must skip them to avoid the
 * double-handling / un-offset-rect bug.
 */
export function shouldPreviewHandleInspectorMessage(messageType: unknown): boolean {
  if (typeof messageType !== 'string') {
    return false;
  }

  return !INSPECTOR_MESSAGE_TYPES_OWNED_BY_INSPECTOR.has(messageType);
}

export function resolvePreviewBootProgress(input: {
  workspaceReady: boolean;
  previewsLength: number;
  isStartingPreview: boolean;
  isRefreshingPorts: boolean;
  previewRunFailed: boolean;
  previewStatus?: string;
  upstreamNotReady?: boolean;
}) {
  const status = input.previewStatus?.toLowerCase() ?? '';

  /*
   * A registered preview entry is NOT proof the dev server answers. When the
   * iframe reports the upstream is not up yet, the panel already tells the user
   * "Preview server is still starting; retrying…" — claiming step `ready` at
   * 100% at the same time put two contradictory statements in the same panel
   * (and the state could stay frozen there when no server ever came up).
   * Whatever the panel says in its task line wins over the mere existence of a
   * preview entry.
   */
  if (input.upstreamNotReady) {
    return { activeStep: 'server' as PreviewBootStepId, progress: 76 };
  }

  if (input.previewsLength > 0) {
    return { activeStep: 'ready' as PreviewBootStepId, progress: 100 };
  }

  if (input.previewRunFailed) {
    return { activeStep: 'server' as PreviewBootStepId, progress: 82 };
  }

  if (!input.workspaceReady || status.includes('install') || status.includes('dependenc')) {
    return { activeStep: 'dependencies' as PreviewBootStepId, progress: 24 };
  }

  if (input.isStartingPreview || status.includes('build') || status.includes('running')) {
    // A start request can still be detecting a command. Keep the step for stall tracking only.
    return { activeStep: 'build' as PreviewBootStepId, progress: null };
  }

  if (
    input.isRefreshingPorts ||
    status.includes('port') ||
    status.includes('dev server') ||
    status.includes('detect')
  ) {
    return { activeStep: 'server' as PreviewBootStepId, progress: 76 };
  }

  return { activeStep: 'server' as PreviewBootStepId, progress: 68 };
}

function getWindowSizes(t: Translate): WindowSize[] {
  return [
    {
      name: t('idePanels.preview.deviceIphoneSe'),
      width: 375,
      height: 667,
      icon: 'i-ph:device-mobile',
      hasFrame: true,
      frameType: 'mobile',
    },
    {
      name: t('idePanels.preview.deviceIphone'),
      width: 390,
      height: 844,
      icon: 'i-ph:device-mobile',
      hasFrame: true,
      frameType: 'mobile',
    },
    {
      name: t('idePanels.preview.deviceIphoneProMax'),
      width: 428,
      height: 926,
      icon: 'i-ph:device-mobile',
      hasFrame: true,
      frameType: 'mobile',
    },
    {
      name: t('idePanels.preview.deviceIpadMini'),
      width: 768,
      height: 1024,
      icon: 'i-ph:device-tablet',
      hasFrame: true,
      frameType: 'tablet',
    },
    {
      name: t('idePanels.preview.deviceIpadAir'),
      width: 820,
      height: 1180,
      icon: 'i-ph:device-tablet',
      hasFrame: true,
      frameType: 'tablet',
    },
    {
      name: t('idePanels.preview.deviceIpadPro11'),
      width: 834,
      height: 1194,
      icon: 'i-ph:device-tablet',
      hasFrame: true,
      frameType: 'tablet',
    },
    {
      name: t('idePanels.preview.deviceIpadPro13'),
      width: 1024,
      height: 1366,
      icon: 'i-ph:device-tablet',
      hasFrame: true,
      frameType: 'tablet',
    },
    {
      name: t('idePanels.preview.deviceSmallLaptop'),
      width: 1280,
      height: 800,
      icon: 'i-ph:laptop',
      hasFrame: true,
      frameType: 'laptop',
    },
    {
      name: t('idePanels.preview.deviceLaptop'),
      width: 1366,
      height: 768,
      icon: 'i-ph:laptop',
      hasFrame: true,
      frameType: 'laptop',
    },
    {
      name: t('idePanels.preview.deviceLargeLaptop'),
      width: 1440,
      height: 900,
      icon: 'i-ph:laptop',
      hasFrame: true,
      frameType: 'laptop',
    },
    {
      name: t('idePanels.preview.deviceDesktop'),
      width: 1920,
      height: 1080,
      icon: 'i-ph:monitor',
      hasFrame: true,
      frameType: 'desktop',
    },
    {
      name: t('idePanels.preview.device4k'),
      width: 3840,
      height: 2160,
      icon: 'i-ph:monitor',
      hasFrame: true,
      frameType: 'desktop',
    },
  ];
}

function getPreviewTips(t: Translate) {
  return [
    { icon: MessageSquare, text: t('idePanels.preview.tipAgent') },
    { icon: Cloud, text: t('idePanels.preview.tipDeploy') },
    { icon: Pencil, text: t('idePanels.preview.tipFiles') },
    { icon: UserPlus, text: t('idePanels.preview.tipCollaborators') },
    { icon: History, text: t('idePanels.preview.tipSnapshots') },
    { icon: Settings, text: t('idePanels.preview.tipEnvironment') },
    { icon: ExternalLink, text: t('idePanels.preview.tipWindow') },
    { icon: Sparkles, text: t('idePanels.preview.tipPorts') },
    { icon: Shield, text: t('idePanels.preview.tipIsolation') },
    { icon: Globe, text: t('idePanels.preview.tipDomains') },
    { icon: Database, text: t('idePanels.preview.tipDatabase') },
    { icon: Smartphone, text: t('idePanels.preview.tipDevices') },
  ];
}

function getPreviewSplashSlides(t: Translate): SplashSlide[] {
  return [
    {
      layout: 'icon-hero',
      icon: Sparkles,
      headline: t('idePanels.preview.slidePreparing'),
      subtitle: t('idePanels.preview.slidePreparingBody'),
      color: 'var(--vc-ide-accent-action)',
    },
    {
      layout: 'two-column',
      icon: Zap,
      headline: t('idePanels.preview.slideAutomatic'),
      subtitle: t('idePanels.preview.slideAutomaticBody'),
      color: 'var(--vc-ide-accent-warning)',
      stats: [
        { label: t('idePanels.preview.portScans'), value: t('idePanels.preview.automatic') },
        { label: t('idePanels.preview.devServer'), value: t('idePanels.preview.live') },
      ],
    },
    {
      layout: 'tips-carousel',
      icon: Lightbulb,
      headline: t('idePanels.preview.slideBooting'),
      subtitle: t('idePanels.preview.slideBootingBody'),
      color: 'var(--vc-ide-accent-success)',
    },
    {
      layout: 'icon-grid',
      icon: Puzzle,
      headline: t('idePanels.preview.slideConnected'),
      subtitle: t('idePanels.preview.slideConnectedBody'),
      color: 'var(--vc-ide-accent-error)',
      gridItems: [
        { icon: Database, label: t('idePanels.preview.database') },
        { icon: Shield, label: t('idePanels.preview.secrets') },
        { icon: Globe, label: t('idePanels.preview.domains') },
        { icon: Cloud, label: t('idePanels.preview.deployments') },
      ],
    },
    {
      layout: 'stat-highlight',
      icon: Globe,
      headline: t('idePanels.preview.slidePublishing'),
      subtitle: t('idePanels.preview.slidePublishingBody'),
      color: 'var(--vc-ide-accent-action)',
      stats: [
        { label: t('idePanels.preview.tls'), value: t('idePanels.preview.builtIn') },
        { label: t('idePanels.preview.rollback'), value: t('idePanels.preview.oneClick') },
        { label: t('idePanels.preview.logs'), value: t('idePanels.preview.live') },
      ],
    },
  ];
}

function staticPreviewFileContent(files: FileMap, filePath: string) {
  const normalizedTarget = filePath.replaceAll('\\', '/').replace(/^\/+/, '');

  for (const [candidatePath, file] of Object.entries(files)) {
    const normalizedCandidate = candidatePath.replaceAll('\\', '/').replace(/^\/+/, '');

    if (
      (normalizedCandidate === normalizedTarget || normalizedCandidate.endsWith(`/${normalizedTarget}`)) &&
      file?.type === 'file' &&
      typeof file.content === 'string'
    ) {
      return file.content;
    }
  }

  return undefined;
}

function buildStaticPreviewHtml(files: FileMap, language: string, fallbackTitle: string) {
  const indexHtml = staticPreviewFileContent(files, 'index.html');

  if (!indexHtml) {
    return undefined;
  }

  let inlinedAnyModule = false;
  let canInlineModules = true;

  const html = indexHtml.replace(
    /<script\b([^>]*\btype=["']module["'][^>]*)\bsrc=["']([^"']+)["']([^>]*)><\/script>/gi,
    (match, beforeSrc: string, sourcePath: string, afterSrc: string) => {
      let decodedSourcePath = sourcePath;

      try {
        decodedSourcePath = decodeURIComponent(sourcePath);
      } catch {
        // malformed percent-encoding in the script src — fall back to the raw path
      }

      const normalizedSourcePath = decodedSourcePath.replace(/^\/+/, '');
      const source = staticPreviewFileContent(files, normalizedSourcePath);

      if (!source || /\b(?:import|export)\b/.test(source)) {
        canInlineModules = false;

        return match;
      }

      inlinedAnyModule = true;

      return `<script ${beforeSrc} ${afterSrc}>${source}</script>`;
    },
  );

  if (/<script\b[^>]*\btype=["']module["'][^>]*\bsrc=["'][^"']+["'][^>]*><\/script>/i.test(indexHtml)) {
    return inlinedAnyModule && canInlineModules ? html : buildBoltTemplateStaticPreview(files, language, fallbackTitle);
  }

  return indexHtml;
}

function buildBoltTemplateStaticPreview(files: FileMap, language: string, fallbackTitle: string) {
  const appSource =
    staticPreviewFileContent(files, 'src/App.tsx') ??
    staticPreviewFileContent(files, 'src/App.jsx') ??
    staticPreviewFileContent(files, 'src/App.ts') ??
    staticPreviewFileContent(files, 'src/App.js');

  if (!appSource || !appSource.includes('Created from Bolt template')) {
    return undefined;
  }

  const title = jsonLiteralFromJsxTextExpression(appSource.match(/<h1>\{([^}]+)\}<\/h1>/)?.[1]);
  const subtitle = jsonLiteralFromJsxTextExpression(appSource.match(/<p>\{([^}]+)\}<\/p>/)?.[1]);

  if (!title && !subtitle) {
    return undefined;
  }

  const styles = staticPreviewFileContent(files, 'src/styles.css') ?? '';

  return `<!doctype html>
<html lang="${language.startsWith('fr') ? 'fr' : 'en'}">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapeHtml(title ?? fallbackTitle)}</title>
    <style>${styles}</style>
  </head>
  <body>
    <main class="app-shell">
      <section class="hero">
        ${title ? `<h1>${escapeHtml(title)}</h1>` : ''}
        ${subtitle ? `<p>${escapeHtml(subtitle)}</p>` : ''}
      </section>
    </main>
  </body>
</html>`;
}

function jsonLiteralFromJsxTextExpression(value?: string) {
  if (!value) {
    return undefined;
  }

  try {
    const parsed = JSON.parse(value.trim());

    return typeof parsed === 'string' ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function escapeHtml(value: string) {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export const Preview = memo(
  ({
    setSelectedElement,
    projectId,
    autoStart: requestedAutoStart = true,
    previewDevice = 'desktop',
    onPreviewDeviceChange,
    onOpenLogsRight,
    onOpenSourceFile,
  }: PreviewProps) => {
    const { t, i18n } = useTranslation();
    const activeLanguage = i18n.resolvedLanguage ?? i18n.language;
    const windowSizes = useMemo(() => getWindowSizes(t), [t]);
    const previewBootSteps = useMemo(() => getPreviewBootSteps(t), [t]);
    const iframeRef = useRef<HTMLIFrameElement>(null);
    const containerRef = useRef<HTMLDivElement>(null);
    const logsButtonRef = useRef<HTMLButtonElement>(null);
    const logsOpenerRef = useRef<HTMLButtonElement | null>(null);
    const windowMenuRef = useRef<HTMLDivElement>(null);
    const windowMenuTriggerRef = useRef<HTMLButtonElement>(null);

    // One-shot guard: auto-reload a blank (served-but-never-mounted) preview at most once.
    const blankRecoveredRef = useRef(false);

    /*
     * How many times the boot loop has relaunched the dev server for the current
     * (portless) session — bounds the auto-retry so a dev-server-absent 502 keeps
     * relaunching but never hammers forever (see shouldRunPreviewBootLoop).
     */
    const bootAttemptsRef = useRef(0);
    const pendingStart = useRef<symbol>();

    // Keep the attempt identifiable if its promise settles before the live probe.
    const latestStart = useRef<symbol>();
    const bootProject = useRef(projectId);
    const reopenKickedSessionRef = useRef<string | null>(null);
    const cancelBootTimers = useRef<() => void>();

    // Keep the retry identity after its promise settles while waiting for a port.
    const [manualAttempt, setManualAttempt] = useState<symbol>();
    const manualStart = manualAttempt !== undefined;
    const [startOverdue, setStartOverdue] = useState(false);
    const inputRef = useRef<HTMLInputElement>(null);
    const previewReloadTimer = useRef<number | undefined>();
    const previewLoadRetryRef = useRef(0);
    const upstreamTimer = useRef<number | undefined>();
    const visibleFrame = useRef<HTMLIFrameElement>();

    // Parent-side focus survives a return to the IDE, even for opaque documents.
    const interactedFrame = useRef<HTMLIFrameElement>();

    const protectFocusedFrame = useCallback(() => {
      const frame = iframeRef.current;

      if (frame && document.activeElement === frame) {
        interactedFrame.current = frame;
      }
    }, []);
    useEffect(() => {
      const rememberFocus = () => {
        protectFocusedFrame();

        // Chromium can update activeElement after dispatching the parent blur.
        queueMicrotask(protectFocusedFrame);
      };
      window.addEventListener('blur', rememberFocus);

      return () => window.removeEventListener('blur', rememberFocus);
    }, [protectFocusedFrame]);

    const protectedFrame = useCallback(
      (frame: HTMLIFrameElement) => {
        protectFocusedFrame();
        return interactedFrame.current === frame;
      },
      [protectFocusedFrame],
    );

    const recoveredFrame = useRef<HTMLIFrameElement>();
    const pendingReady = useRef<{ frame: HTMLIFrameElement; attempt?: symbol; at: number }>();
    const [activePreviewIndex, setActivePreviewIndex] = useState(0);
    const [isPortDropdownOpen, setIsPortDropdownOpen] = useState(false);
    const [isFullscreen, setIsFullscreen] = useState(false);
    const hasSelectedPreview = useRef(false);
    const previewStoppedByUser = useStore(workbenchStore.previewStoppedByUser);
    const previewServerState = useStore(workbenchStore.previewServerState);

    const previewFrameSuppressed = previewStoppedByUser;

    const autoStart = requestedAutoStart && !previewStoppedByUser;
    const previews = useStore(workbenchStore.previews);
    const workspaceLoading = useStore(workbenchStore.workspaceLoading);
    const workspaceStatus = useStore(workbenchStore.workspaceStatus);
    const workspaceLogs = useStore(workbenchStore.workspaceLogs);
    const workspaceError = useStore(workbenchStore.workspaceError);
    const files = useStore(workbenchStore.files);

    const normalizedActivePreviewIndex = previews[activePreviewIndex]
      ? activePreviewIndex
      : previews.length > 0
        ? 0
        : -1;

    const activePreview =
      !previewFrameSuppressed && normalizedActivePreviewIndex >= 0 ? previews[normalizedActivePreviewIndex] : undefined;

    useReportPreviewPort(projectId, activePreview?.port);

    const [displayPath, setDisplayPath] = useState('/');
    const [currentAddress, setAddressInput] = useState('/');
    const [addressDraft, setAddressDraft] = useState<string>();
    const addressInput = addressDraft ?? currentAddress;

    // Resolve the port and URL together so a port switch never mounts the previous URL.
    const endpoint = JSON.stringify([projectId, workspaceStatus?.id, activePreview?.port, activePreview?.baseUrl]);
    const [navigation, setNavigation] = useState<{ endpoint: string; url: string }>();
    const iframeUrl = navigation?.endpoint === endpoint ? navigation.url : activePreview?.baseUrl;
    const [isSelectionMode, setIsSelectionMode] = useState(false);
    const [isInspectorMode, setIsInspectorMode] = useState(false);
    const [isDeviceModeOn, setIsDeviceModeOn] = useState(false);
    const [widthPercent, setWidthPercent] = useState<number>(37.5);
    const [currentWidth, setCurrentWidth] = useState<number>(0);

    const resizingState = useRef({
      isResizing: false,
      side: null as ResizeSide,
      startX: 0,
      startWidthPercent: 37.5,
      windowWidth: window.innerWidth,
      pointerId: null as number | null,
    });

    /*
     * Mirror of resizingState.current.isResizing in React state so the resize
     * dimension overlay re-renders (the ref was read in JSX, which never triggers
     * a re-render → the opacity fade-in stuttered / didn't apply).
     */
    const [isResizing, setIsResizing] = useState(false);

    // Reduce scaling factor to make resizing less sensitive
    const SCALING_FACTOR = 1;

    const [isWindowSizeDropdownOpen, setIsWindowSizeDropdownOpen] = useState(false);

    useEffect(() => {
      if (!isWindowSizeDropdownOpen) {
        return undefined;
      }

      const dismissOutside = (event: PointerEvent | FocusEvent) => {
        if (event.target instanceof Node && !windowMenuRef.current?.contains(event.target)) {
          setIsWindowSizeDropdownOpen(false);
        }
      };
      const handleWindowMenuKey = (event: KeyboardEvent) => {
        if (!(event.target instanceof Node) || !windowMenuRef.current?.contains(event.target)) {
          return;
        }

        if (event.key === 'Escape') {
          event.preventDefault();
          setIsWindowSizeDropdownOpen(false);
          windowMenuTriggerRef.current?.focus();
        } else if (event.key === 'Tab' && event.shiftKey && event.target === windowMenuTriggerRef.current) {
          // WebKit can retain focus on the opener when tabbing backwards across the popover.
          event.preventDefault();
          setIsWindowSizeDropdownOpen(false);
          logsButtonRef.current?.focus();
        }
      };

      /*
       * A pane can clip the fixed backdrop. Observe the document as well so
       * clicks or keyboard focus in another dock still dismiss this popover.
       */
      document.addEventListener('pointerdown', dismissOutside, true);
      document.addEventListener('focusin', dismissOutside);

      /*
       * The IDE keybinding listener consumes Escape during window capture.
       * Listen on the same target so it cannot strand this focused popover.
       */
      window.addEventListener('keydown', handleWindowMenuKey, true);

      return () => {
        document.removeEventListener('pointerdown', dismissOutside, true);
        document.removeEventListener('focusin', dismissOutside);
        window.removeEventListener('keydown', handleWindowMenuKey, true);
      };
    }, [isWindowSizeDropdownOpen]);

    const [selectedWindowSize, setSelectedWindowSize] = useState<WindowSize>(windowSizes[0]);
    const [isLandscape, setIsLandscape] = useState(false);
    const [showDeviceFrame, setShowDeviceFrame] = useState(true);
    const [showDeviceFrameInPreview, setShowDeviceFrameInPreview] = useState(false);
    const expoUrl = useStore(expoUrlAtom);
    const [isExpoQrModalOpen, setIsExpoQrModalOpen] = useState(false);
    const [isRefreshingPorts, setIsRefreshingPorts] = useState(false);
    const [isStartingPreview, setIsStartingPreview] = useState(false);

    // Keep the outcome of an actual start attempt distinct from speculative task labels.
    const [status, setPreviewStatus] = useState<string | { notice: string }>();
    const startupNotice = typeof status === 'object' ? status.notice : undefined;
    const previewStatus = typeof status === 'string' ? status : startupNotice;
    const [hasAppliedChanges, setHasAppliedChanges] = useState(false);
    const lastContentAt = useRef<Date>();
    const previewDocumentErrorRef = useRef<string | undefined>();

    const [reportedPreviewError, setReportedPreviewError] = useState<{
      source?: { path: string; line: number };
    }>();

    const [upstreamFailed, setUpstreamFailed] = useState(false);
    const [previewRunFailed, setPreviewRunFailed] = useState(false);
    useEffect(() => {
      if (previewStoppedByUser) {
        pendingStart.current = undefined;
        latestStart.current = undefined;
        setManualAttempt(undefined);
        setStartOverdue(false);
        setIsStartingPreview(false);
        setPreviewStatus(undefined);
        setPreviewRunFailed(false);
        setReportedPreviewError(undefined);

        if (previewReloadTimer.current !== undefined) {
          window.clearTimeout(previewReloadTimer.current);
          previewReloadTimer.current = undefined;
        }
      }
    }, [previewStoppedByUser]);

    const [previewFrameLoaded, setPreviewFrameLoaded] = useState(false);

    const [loadedPreview, setLoadedPreview] = useState<{
      url: string;
      port?: number;
      workspaceId?: string;
      attempt?: symbol;
      frame: HTMLIFrameElement;
      provisional: boolean;
      gatewayFailure: boolean;
      readyBeforeLoad: boolean;
    }>();

    const loadedPreviewUrl = loadedPreview?.url;
    const previewLoadIdentityRef = useRef<string | undefined>();

    /*
     * BUG-PREVIEW-REMOUNT-001 — « cette application a déjà rendu ici ».
     * Remis à zéro quand on change de projet : un autre projet n'hérite pas
     * du crédit du précédent, sinon son vrai démarrage à froid serait masqué.
     */
    const aDejaServiRef = useRef(false);
    const projetServiRef = useRef<string | undefined>();

    if (projetServiRef.current !== projectId) {
      projetServiRef.current = projectId;
      aDejaServiRef.current = false;
    }

    const [logsOpen, setLogsOpen] = useState(false);

    /*
     * SUR TÉLÉPHONE, L'URL SE LIT EN 13 PX ET S'ÉDITE EN 16 PX. Le champ garde
     * le plancher iOS de 16 px (IOS-ZOOM-001 : en dessous, Safari zoome au focus
     * et ne dézoome jamais) ; mais Avi, 07/09 08:19 : « tu as réduit la police
     * du contenu comme le reste, où il y a l'URL ». Hors édition, c'est un
     * bouton en 13 px qui montre l'adresse ; un appui révèle le champ, à 16 px,
     * et le focalise — la police rendue au focus reste au plancher, donc pas de
     * zoom. Sur bureau, le bouton n'existe pas (CSS) et le champ reste seul.
     */
    const [adresseEnEdition, setAdresseEnEdition] = useState(false);
    const [activeLogTab, setActiveLogTab] = useState<PreviewLogTab>('webview');
    const [devToolsOpen, setDevToolsOpen] = useState(false);
    const [capturingThumbnail, setCapturingThumbnail] = useState(false);
    const [activeDevToolsTab, setActiveDevToolsTab] = useState<PreviewDevToolsTab>('console');

    const [previewConsoleEvents, setPreviewConsoleEvents] = useState<
      Array<{ level: string; message: string; source?: { path: string; line: number } }>
    >([]);

    const [previewNetworkEvents, setPreviewNetworkEvents] = useState<
      Array<{ method: string; url: string; status: string; source: string }>
    >([]);

    const [selectedPreviewElement, setSelectedPreviewElement] = useState<ElementInfo | null>(null);

    const [devToolsProject, setDevToolsProject] = useState(projectId);

    if (devToolsProject !== projectId) {
      setDevToolsProject(projectId);
      setPreviewConsoleEvents([]);
      setPreviewNetworkEvents([]);
      setSelectedPreviewElement(null);
    }

    const workspaceReady = !projectId || (!workspaceLoading && Boolean(workspaceStatus));

    const previewableFilesSignature = Object.keys(files)
      .filter((filePath) =>
        /(^|\/)(package\.json|index\.html|src\/App\.(tsx|ts|jsx|js)|app\/page\.(tsx|ts|jsx|js))$/.test(filePath),
      )
      .sort()
      .join('|');

    const staticPreviewHtml = useMemo(
      () => buildStaticPreviewHtml(files, activeLanguage, t('idePanels.preview.templateTitle')),
      [activeLanguage, files, t],
    );

    const hasStaticPreview = Boolean(staticPreviewHtml && !activePreview);

    /*
     * Opaque srcdoc origins all serialize as "null". Give each document a new
     * WindowProxy so a queued message cannot impersonate the next document.
     */
    const staticDocumentKey = useMemo(
      () => (staticPreviewHtml ? `static-preview:${projectId ?? 'local'}:${generateId()}` : undefined),
      [projectId, staticPreviewHtml],
    );

    const lastPreviewableFilesSignature = useRef(previewableFilesSignature);

    const visiblePreviewUrl =
      iframeUrl ??
      (activePreview ? `${activePreview.baseUrl}${displayPath.startsWith('/') ? displayPath : `/${displayPath}`}` : '');
    const waitingForFrame = Boolean(
      activePreview && (activePreview.serving === false || !previewFrameLoaded || loadedPreviewUrl !== iframeUrl),
    );
    const previewBootProgress = useMemo(
      () =>
        resolvePreviewBootProgress({
          workspaceReady,
          previewsLength: previews.length,
          isStartingPreview,
          isRefreshingPorts,
          previewRunFailed,
          previewStatus,

          /*
           * Compared against the same translations the panel renders, so this
           * stays correct in every locale without a second source of truth.
           */
          upstreamNotReady:
            waitingForFrame ||
            previewStatus === t('idePanels.preview.serverStartingRetry') ||
            previewStatus === t('idePanels.preview.serverUnreachableRetry'),
        }),
      [
        waitingForFrame,
        isRefreshingPorts,
        isStartingPreview,
        previews.length,
        previewRunFailed,
        previewStatus,
        t,
        workspaceReady,
      ],
    );
    const recentPreviewLogs = useMemo(
      () =>
        workspaceLogs
          .map((line) => line.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '').trim())
          .filter(Boolean)
          .slice(-4),
      [workspaceLogs],
    );

    /*
     * BUG-UX-PREVIEW-OVERLAY-LAG: `serving` (HTTP answers + live process, the
     * server-side probe) beats a lagging aggregate `ready`, so the overlay
     * drops as soon as the port actually serves and the frame has loaded —
     * instead of sitting on "Starting dev server" over a rendered app.
     */
    const shouldShowPreviewLoadingOverlay = shouldHoldPreviewLoadingOverlay({
      hasActivePreview: Boolean(activePreview),
      hasIframeUrl: Boolean(iframeUrl),
      ready: activePreview?.ready,
      serving: activePreview?.serving,
      frameLoaded: previewFrameLoaded,
      loadedUrlMatches: loadedPreviewUrl === iframeUrl,
    });

    /*
     * Reopen resume vs cold rebuild. When the workspace pod is genuinely running
     * and a port is already serving, the iframe is only waiting to re-adopt a live
     * app — show the lightweight "Reattaching…" skeleton, NOT the from-scratch
     * install/boot progress. A cold boot (isStartingPreview / no live port) keeps
     * the full rebuild overlay.
     */
    const reattachingRunningPreview =
      shouldReattachRunningPreview(workspaceStatus, previews) && !isStartingPreview && !previewRunFailed;
    const previewLoadingOverlayMode = resolvePreviewBootOverlay({
      overlayVisible: shouldShowPreviewLoadingOverlay,
      reattaching: reattachingRunningPreview,
    });

    /*
     * Mémoire de session : une fois qu'un aperçu vivant a été servi pour ce
     * projet, la perte PASSAGÈRE de l'URL au retour d'onglet ne doit plus être
     * confondue avec un démarrage à froid. Une ref, pas un état : ce fait ne
     * doit pas provoquer de rendu, seulement être consulté.
     */
    if (activePreview) {
      aDejaServiRef.current = true;
    }

    const shouldShowPreviewStartupOverlay = shouldShowStartupOverlay({
      hasServedBefore: aDejaServiRef.current,
      hasActivePreview: Boolean(activePreview),
      hasStaticPreview,
      autoStart,
      previewRunFailed,
      hasWorkspaceError: Boolean(workspaceError),
      isStartingPreview,
      isRefreshingPorts,
      workspaceReady,
      previewStatus,
    });

    const runtimeFrameKey = JSON.stringify([endpoint, iframeUrl]);

    // Ignore timing entries from a previous visit to the same URL.
    const frameTiming = useMemo(() => ({ key: runtimeFrameKey, since: performance.now() }), [runtimeFrameKey]);
    useEffect(() => {
      const previewLoadIdentity = hasStaticPreview ? staticDocumentKey : iframeUrl ? runtimeFrameKey : undefined;

      if (previewLoadIdentityRef.current === previewLoadIdentity) {
        return;
      }

      setUpstreamFailed(false);
      previewLoadIdentityRef.current = previewLoadIdentity;
      visibleFrame.current = undefined;
      recoveredFrame.current = undefined;
      pendingReady.current = undefined;
      lastContentAt.current = undefined;
      previewDocumentErrorRef.current = undefined;
      setReportedPreviewError(undefined);
      previewLoadRetryRef.current = 0;
      setPreviewFrameLoaded(false);
      setLoadedPreview(undefined);

      if (previewLoadIdentity) {
        setPreviewStatus(t('idePanels.preview.loadingWebview'));
      }
    }, [hasStaticPreview, staticDocumentKey, iframeUrl, runtimeFrameKey, t]);

    /*
     * BUG-IDE-006 — DIRE quand le démarrage n'avance plus.
     *
     * Le 2026-08-12, cet écran a tourné ~20 minutes sur « Dév. : démarrage » et
     * « Aperçu — Détection » pendant que le pod n'avait ni `node_modules` ni
     * processus vite : l'installation ne POUVAIT pas aboutir. Rien ne le
     * signalait — un rouet qui tourne dit « ça avance », et l'écran d'un
     * démarrage impossible était identique à celui d'un démarrage lent.
     *
     * On mesure le silence depuis le dernier CHANGEMENT D'ÉTAPE, jamais depuis
     * l'ouverture : un démarrage lent mais qui progresse passe d'étape en étape
     * et ne bascule donc jamais. C'est ce qui empêche d'annoncer « bloqué » sur
     * une installation saine — un faux « c'est planté » serait un mensonge
     * d'état de plus, très exactement ce qu'on corrige ici.
     */
    const dernierProgresRef = useRef<number | undefined>(undefined);
    const [horlogeDeDemarrage, setHorlogeDeDemarrage] = useState<number | undefined>(undefined);
    const etapeDeDemarrage = previewBootProgress.activeStep;
    const unEcranDeDemarrageEstVisible = !activePreview && !previewRunFailed && !workspaceError;

    useEffect(() => {
      if (!unEcranDeDemarrageEstVisible) {
        dernierProgresRef.current = undefined;
        setHorlogeDeDemarrage(undefined);

        return undefined;
      }

      // Tout changement d'étape EST un progrès : le compteur repart de zéro.
      dernierProgresRef.current = Date.now();
      setHorlogeDeDemarrage(Date.now());

      const battement = window.setInterval(() => setHorlogeDeDemarrage(Date.now()), BATTEMENT_DEMARRAGE_MS);

      return () => window.clearInterval(battement);
    }, [projectId, manualAttempt, etapeDeDemarrage, unEcranDeDemarrageEstVisible]);

    const startPending =
      Boolean(pendingStart.current) ||
      startOverdue ||
      (previewServerState.status === 'starting' && workbenchStore.isPreviewServerStarting());

    const demarrageEstBloque =
      unEcranDeDemarrageEstVisible &&
      demarrageBloque(msDepuisLeDernierProgres(dernierProgresRef.current, horlogeDeDemarrage ?? 0));

    /*
     * Le MÊME geste que « Relancer » de l'écran d'échec, extrait pour être
     * offert aussi quand le démarrage se tait (BUG-IDE-006). Deux copies du
     * même geste divergent ; une seule ne peut pas.
     */
    // A new translation function must not restart the boot clock.
    const bootTranslation = useRef(t);
    bootTranslation.current = t;

    // All entry points share the same in-flight guard, including effects in the same render.
    const startPreviewServer = useCallback(
      async (kind: 'auto' | 'reopen' | 'retry' | 'install' | 'autoInstall' = 'auto') => {
        const translate = bootTranslation.current;
        const manual = kind === 'retry' || kind === 'install';
        const install = kind === 'install' || kind === 'autoInstall';

        if (pendingStart.current || (!manual && workbenchStore.previewStoppedByUser.get())) {
          return;
        }

        const attempt = Symbol();
        pendingStart.current = attempt;
        latestStart.current = attempt;

        if (manual) {
          previewLoadRetryRef.current = 0;
          bootAttemptsRef.current = 0;
          cancelBootTimers.current?.();
          setManualAttempt(attempt);
          setStartOverdue(false);
          setUpstreamFailed(false);
        }

        setIsStartingPreview(true);
        setPreviewRunFailed(false);
        setPreviewStatus(
          install
            ? translate('idePanels.preview.reinstallStatus')
            : manual
              ? translate('idePanels.preview.restartStatus')
              : kind === 'reopen'
                ? translate('idePanels.preview.reopening')
                : undefined,
        );

        if (kind === 'install') {
          toast.info(translate('idePanels.preview.reinstalling'), { toastId: 'preview-reinstall-deps' });
        }

        try {
          const label = await (install
            ? workbenchStore.reinstallDependencies(manual ? { intent: 'user' } : undefined)
            : manual
              ? workbenchStore.restartPreviewServer({ intent: 'user' })
              : workbenchStore.startPreviewServer());

          if (pendingStart.current !== attempt || workbenchStore.previewStoppedByUser.get()) {
            return;
          }

          const runningCommand = workbenchStore.previewServerState.get()?.command;

          const startStatus = previewStartStatus(label, runningCommand, (command) =>
            translate('idePanels.preview.startingCommand', { label: command }),
          );
          setPreviewStatus(label === runningCommand ? { notice: startStatus } : startStatus);
        } catch (error) {
          if (pendingStart.current !== attempt || workbenchStore.previewStoppedByUser.get()) {
            return;
          }

          const message = error instanceof Error ? error.message : String(error);
          setPreviewStatus({
            notice: translate(
              install
                ? 'idePanels.preview.reinstallFailed'
                : manual
                  ? 'idePanels.preview.restartFailed'
                  : 'idePanels.preview.startFailed',
            ),
          });

          if (shouldLatchPreviewStartFailure({ manual, message })) {
            // Cancel synchronously, before React commits the failure state.
            cancelBootTimers.current?.();
            setPreviewRunFailed(true);
            setIsStartingPreview(false);
          }
        } finally {
          if (pendingStart.current === attempt) {
            pendingStart.current = undefined;
          }
        }
      },
      [],
    );

    const relancerLeDemarrage = useCallback(() => void startPreviewServer('retry'), [startPreviewServer]);

    const openPreviewLogs = useCallback<MouseEventHandler<HTMLButtonElement>>(
      (event) => {
        logsOpenerRef.current = event.currentTarget;
        setActiveLogTab('server');
        setLogsOpen(true);
        onOpenLogsRight?.();
      },
      [onOpenLogsRight],
    );

    const copyPreviewUrl = useCallback(async () => {
      if (!visiblePreviewUrl) {
        return;
      }

      const current = activePreview && currentPreviewAddress(iframeRef.current, activePreview.baseUrl);
      await navigator.clipboard?.writeText(current?.href ?? visiblePreviewUrl);
      toast.success(t('idePanels.preview.urlCopied'));
    }, [t, visiblePreviewUrl, activePreview]);

    const handleInspectorElementSelect = useCallback(
      (element: ElementInfo) => {
        setSelectedElement?.(element);
        setSelectedPreviewElement(element);
        setDevToolsOpen(true);
        setActiveDevToolsTab('elements');

        void navigator.clipboard?.writeText(element.displayText ?? '').catch(() => {
          // Selection must keep working even when the browser blocks clipboard access.
        });
      },
      [setSelectedElement],
    );

    const resolveSourceFileForElement = useCallback(
      (element: ElementInfo | null) => {
        if (!element) {
          return undefined;
        }

        const sourceFiles = Object.keys(files).filter(
          (filePath) =>
            !filePath.includes('/node_modules/') && /\.(tsx|ts|jsx|js|html|css|scss)$/i.test(filePath.split('?')[0]),
        );

        const terms = [
          element.id,
          element.className,
          ...element.className.split(/\s+/),
          element.textContent?.trim().slice(0, 80),
          element.tagName?.toLowerCase(),
        ].filter((term): term is string => Boolean(term && term.trim().length > 1));

        let bestMatch: { filePath: string; score: number } | undefined;

        for (const filePath of sourceFiles) {
          const file = files[filePath];
          const contents = file?.type === 'file' ? (file.content ?? '') : '';

          let score = 0;

          if (/src\/App\.(tsx|ts|jsx|js)$/i.test(filePath) || /index\.html$/i.test(filePath)) {
            score += 2;
          }

          for (const term of terms) {
            if (contents.includes(term)) {
              score += term.length > 12 ? 4 : 2;
            }
          }

          if (!bestMatch || score > bestMatch.score) {
            bestMatch = { filePath, score };
          }
        }

        /*
         * sourceFiles may be empty — return undefined explicitly so the caller's
         * `!filePath` guard handles "no source" instead of leaking `undefined`.
         */
        return bestMatch && bestMatch.score > 0 ? bestMatch.filePath : (sourceFiles[0] ?? undefined);
      },
      [files],
    );

    const openSelectedElementSource = useCallback(() => {
      const element = selectedPreviewElement;

      /*
       * F3 — prefer the exact JSX source location (file:line) recovered from the
       * element's React fiber when the injected inspector script provided it.
       * This opens the precise line instead of the heuristic best-guess file.
       */
      const exactFile = element?.source?.fileName ? resolvePreviewSourcePath(element.source.fileName) : undefined;

      if (exactFile) {
        const line = element?.source?.lineNumber ?? 1;
        openPreviewSource(exactFile, line);
        toast.info(t('idePanels.preview.openedFileLine', { path: exactFile.replace(/^\/?/, ''), line }));

        return;
      }

      // Fallback: content-heuristic file match (no line) when no fiber source.
      const filePath = resolveSourceFileForElement(element);

      if (!filePath) {
        toast.info(t('idePanels.preview.noMatchingSource'));
        return;
      }

      onOpenSourceFile?.(filePath);
      toast.info(t('idePanels.preview.openedFile', { path: filePath.replace(/^\/?/, '') }));
    }, [onOpenSourceFile, resolveSourceFileForElement, selectedPreviewElement, t]);

    useEffect(() => {
      /*
       * A → B → A starts a fresh attempt each time. Replaying effects for
       * the same project must keep its in-flight guard.
       */
      if (bootProject.current === projectId) {
        return;
      }

      bootProject.current = projectId;
      pendingStart.current = undefined;
      latestStart.current = undefined;
      reopenKickedSessionRef.current = null;
      bootAttemptsRef.current = 0;
      setPreviewRunFailed(false);
      setIsStartingPreview(false);
      setManualAttempt(undefined);
      setStartOverdue(false);
      setPreviewStatus(undefined);
    }, [projectId]);

    useEffect(() => {
      return () => {
        const iframe = iframeRef.current;

        if (iframe) {
          iframe.removeAttribute('src');
          iframe.src = 'about:blank';
        }
      };
    }, []);

    useEffect(() => {
      if (!projectId || previews.length === 0) {
        return undefined;
      }

      let cancelled = false;

      getProjectIdeMemory(projectId)
        .then((memory) => {
          if (cancelled) {
            return;
          }

          const previewIndex = memory.ui?.previewIndex;

          if (typeof previewIndex === 'number' && previews[previewIndex]) {
            setActivePreviewIndex(previewIndex);
            hasSelectedPreview.current = true;
          }

          if (memory.ui?.previewPath) {
            setDisplayPath(memory.ui.previewPath);
          }
        })
        .catch((error) => console.error('Failed to restore preview memory', error));

      return () => {
        cancelled = true;
      };
    }, [projectId, previews]);

    useEffect(() => {
      if (!projectId) {
        return undefined;
      }

      const saveTimer = window.setTimeout(() => {
        saveProjectIdeMemory(projectId, {
          ui: {
            previewIndex: Math.max(normalizedActivePreviewIndex, 0),
            previewPath: displayPath,
          },
        }).catch((error) => console.error('Failed to persist preview memory', error));
      }, 400);

      return () => window.clearTimeout(saveTimer);
    }, [projectId, normalizedActivePreviewIndex, displayPath]);

    /*
     * FILET : un cadre garé sur `about:blank` alors qu'on connaît son URL est
     * repointé.
     *
     * Mesuré en production le 2026-09-24 : le serveur de développement tournait
     * et servait l'application — `/`, `src/main.tsx`, `src/App.tsx` tous en 200 —
     * la barre d'adresse portait l'URL, et le cadre restait vide.
     *
     * React pose `src={iframeUrl}` ; le rechargement écrit
     * `frame.src = 'about:blank'` IMPÉRATIVEMENT (le rebond voulu de BUG-A) puis
     * repointe après un délai. Si ce second temps n'a pas lieu, React ne répare
     * rien — sa prop n'a pas changé, donc il ne réécrit pas l'attribut — et le
     * cadre reste blanc pour toujours. Ce filet ferme cette classe entière, quelle
     * qu'en soit la cause immédiate.
     *
     * Il ne touche JAMAIS un cadre qui porte déjà une page : sur un aperçu en
     * cours de démarrage, un rechargement coûterait le démarrage lui-même.
     */
    useEffect(() => {
      if (!iframeUrl) {
        return undefined;
      }

      const verifier = () => {
        if (workbenchStore.previewStoppedByUser.get()) {
          return;
        }

        const frame = iframeRef.current;

        if (!frame) {
          return;
        }

        const decision = decisionDeRepointage({ src: frame.src, urlVoulue: iframeUrl });

        if (decision.repointer) {
          frame.src = decision.vers;
        }
      };

      const minuterie = window.setInterval(verifier, 1500);
      const premiere = window.setTimeout(verifier, 400);

      return () => {
        window.clearInterval(minuterie);
        window.clearTimeout(premiere);
      };
    }, [iframeUrl]);

    const activeBase = activePreview?.baseUrl;

    useEffect(() => {
      setNavigation(undefined);
      setDisplayPath('/');
      setAddressInput(activeBase ?? '/');
      setAddressDraft(undefined);
    }, [endpoint, activeBase]);

    useEffect(() => {
      if (!activePreview) {
        return;
      }

      const { baseUrl } = activePreview;
      setPreviewNetworkEvents((events) =>
        [
          {
            method: 'GET',
            url: baseUrl,
            status: activePreview.ready === false ? 'detecting' : 'ready',
            source: `port:${activePreview.port}`,
          },
          ...events,
        ].slice(0, 80),
      );
    }, [activePreview]);

    const findMinPortIndex = useCallback(
      (minIndex: number, preview: { port: number }, index: number, array: { port: number }[]) => {
        return preview.port < array[minIndex].port ? index : minIndex;
      },
      [],
    );

    useEffect(() => {
      if (previews.length > 1 && !hasSelectedPreview.current) {
        const minPortIndex = previews.reduce(findMinPortIndex, 0);
        setActivePreviewIndex(minPortIndex);
      }
    }, [previews, findMinPortIndex]);

    useEffect(() => {
      if (previews.length > 0 && !previews[activePreviewIndex]) {
        setActivePreviewIndex(0);
        hasSelectedPreview.current = false;
      }
    }, [activePreviewIndex, previews]);

    const refreshPorts = useCallback(async () => {
      if (workbenchStore.previewStoppedByUser.get()) {
        return;
      }

      setIsRefreshingPorts(true);
      setPreviewStatus(undefined);

      try {
        await workbenchStore.refreshRuntimePorts();
      } catch {
        setPreviewStatus(t('idePanels.preview.refreshPortsFailed'));
      } finally {
        setIsRefreshingPorts(false);
      }
    }, [t]);

    const reloadPreview = useCallback(
      (reason = 'manual') => {
        if (workbenchStore.previewStoppedByUser.get()) {
          return;
        }

        const iframe = iframeRef.current;

        if (!iframe) {
          void refreshPorts();
          return;
        }

        if (reason !== 'manual' && protectedFrame(iframe)) {
          return;
        }

        const currentSrc = iframe.src;
        const target = iframeUrl ?? (currentSrc && currentSrc !== 'about:blank' ? currentSrc : undefined);

        if (!target) {
          void refreshPorts();
          return;
        }

        pendingReady.current = undefined;

        if (reason === 'runtime:ready' || reason.startsWith('upstream-')) {
          // Automatic transport retries must not read the child window or discard its diagnostics.
          if (previewDocumentErrorRef.current || visibleFrame.current === iframe) {
            return;
          }

          iframe.src = target;
        } else {
          visibleFrame.current = undefined;
          previewDocumentErrorRef.current = undefined;
          setReportedPreviewError(undefined);

          // A manual refresh may also have to rescue a frame parked on about:blank.
          if (beginPreviewFrameReload(iframe) === 'force-navigation') {
            window.setTimeout(() => {
              if (!workbenchStore.previewStoppedByUser.get() && iframeRef.current === iframe) {
                iframe.src = target;
              }
            }, 50);
          }
        }

        setPreviewNetworkEvents((events) =>
          [
            {
              method: 'GET',
              url: target,
              status: 'reloaded',
              source: reason,
            },
            ...events,
          ].slice(0, 80),
        );
      },
      [refreshPorts, iframeUrl, protectedFrame],
    );

    useEffect(() => {
      const unsubscribe = workspaceEvents.on('file:applied', ({ filePath }) => {
        // A reload or visible DOM cannot attest which revision the serving process has picked up.
        setHasAppliedChanges(true);

        if (workbenchStore.previewStoppedByUser.get()) {
          return;
        }

        if (previewReloadTimer.current) {
          window.clearTimeout(previewReloadTimer.current);
        }

        setPreviewStatus(t('idePanels.preview.refreshAfterFile', { path: filePath.replace(/^\/+/, '') }));
        previewReloadTimer.current = window.setTimeout(() => {
          reloadPreview('file:applied');
          previewReloadTimer.current = undefined;
        }, 150);
      });

      return () => {
        unsubscribe();

        if (previewReloadTimer.current) {
          window.clearTimeout(previewReloadTimer.current);
          previewReloadTimer.current = undefined;
        }
      };
    }, [reloadPreview, t]);

    /*
     * A cached serving=true may expose the frame before ready. Require a matching
     * gateway failure or a pending upstream retry before navigating.
     */
    const wasPreviewReadyRef = useRef<PreviewReadyEdgeState>({ key: undefined, ready: undefined });
    useEffect(() => {
      const { next, shouldReload } = evaluatePreviewReadyEdge(
        wasPreviewReadyRef.current,
        activePreview && iframeUrl ? runtimeFrameKey : undefined,
        activePreview?.ready,
      );
      wasPreviewReadyRef.current = next;

      if (!next.ready) {
        pendingReady.current = undefined;
      }

      const frame = iframeRef.current;

      if (
        !frame ||
        !iframeUrl ||
        !activePreview ||
        activePreview.serving === false ||
        workbenchStore.previewStoppedByUser.get() ||
        frame.getAttribute('src') !== iframeUrl ||
        (iframeUrl !== activePreview.baseUrl && !iframeUrl.startsWith(`${activePreview.baseUrl}/`)) ||
        visibleFrame.current === frame ||
        previewDocumentErrorRef.current ||
        previewServerState.status === 'error' ||
        (loadedPreview && loadedPreview.attempt !== latestStart.current && latestStart.current !== undefined) ||
        protectedFrame(frame) ||
        recoveredFrame.current === frame
      ) {
        return;
      }

      /*
       * The probe can recover while the response body is still streaming.
       * Keep the edge for this navigation only. A later load must prove the 502.
       */
      if (shouldReload && loadedPreview?.frame !== frame && previewLoadRetryRef.current === 0) {
        pendingReady.current = { frame, attempt: latestStart.current, at: performance.now() };
        return;
      }

      const gatewayFailure =
        loadedPreview?.frame === frame && loadedPreview.provisional && loadedPreview.gatewayFailure;

      if (!gatewayFailure && previewLoadRetryRef.current === 0) {
        return;
      }

      const frameRendered = previewFrameLoaded && loadedPreviewUrl === iframeUrl && !gatewayFailure;

      const readyEdgeReload =
        shouldReload || (gatewayFailure && loadedPreview.readyBeforeLoad && activePreview.ready === true);

      if (shouldReloadPreviewOnReadyEdge({ readyEdgeReload, frameRendered })) {
        recoveredFrame.current = frame;
        window.clearTimeout(upstreamTimer.current);
        setPreviewFrameLoaded(false);
        setLoadedPreview(undefined);
        setPreviewStatus(bootTranslation.current('idePanels.preview.loadingWebview'));

        reloadPreview('runtime:ready');
      }
    }, [
      activePreview,
      activePreview?.ready,
      activePreview?.serving,
      runtimeFrameKey,
      protectedFrame,
      reloadPreview,
      previewServerState.status,
      previewFrameLoaded,
      loadedPreview,
      loadedPreviewUrl,
      iframeUrl,
    ]);

    // Background capture is optional. Only the explicit camera action should notify the user.
    useAutomaticThumbnail({
      projectId,
      baseUrl: activePreview?.baseUrl,
      ready: activePreview?.ready === true,
      frameRendered: previewFrameLoaded && loadedPreviewUrl === iframeUrl,
    });

    useEffect(() => {
      if (lastPreviewableFilesSignature.current === previewableFilesSignature) {
        return;
      }

      lastPreviewableFilesSignature.current = previewableFilesSignature;

      if (!previewableFilesSignature || previews.length > 0) {
        return;
      }

      if (hasStaticPreview) {
        setPreviewRunFailed(false);
        setPreviewStatus(t('idePanels.preview.staticReady'));
        setIsStartingPreview(false);

        return;
      }

      setPreviewRunFailed(false);
      setPreviewStatus(t('idePanels.preview.filesChanged'));
      setIsStartingPreview(false);
    }, [hasStaticPreview, previewableFilesSignature, previews.length, t]);

    // The command may fail asynchronously after the store returned its label.
    const serverFailure =
      previewServerState.status === 'error' &&
      shouldLatchPreviewStartFailure({
        manual: manualStart,
        message: previewServerState.error ?? '',
      });
    const bootEnabled = shouldRunPreviewBootLoop({
      autoStart,
      workspaceReady,
      hasStaticPreview,
      previewsLength: previews.length,
      previewRunFailed: previewRunFailed || serverFailure,
      hasWorkspaceError: Boolean(workspaceError),
    });

    useEffect(() => {
      if (serverFailure) {
        setIsStartingPreview(false);
      }
    }, [serverFailure]);

    useEffect(() => {
      if (!bootEnabled || manualStart || startOverdue) {
        return;
      }

      void startPreviewServer();
    }, [projectId, bootEnabled, manualStart, startOverdue, startPreviewServer]);

    /*
     * Reopen auto-run (Replit parity). Landing on a desktop project whose workspace
     * pod was stopped or crashed (workspaceNeedsReprovision) must restart the pod AND
     * relaunch the preview automatically — not strand the user behind a manual Run.
     * The boot loop above deliberately bails on workspaceError (so a genuinely dead
     * agent surfaces the recovery UI instead of being hammered), which also means it
     * never fires for a reopened stopped/crashed workspace; startPreviewServer()
     * reprovisions via #ensureWorkspaceProvisioned, so kicking it here revives the
     * pod. Guarded to fire at most once per stopped/crashed session id: if the fresh
     * pod keeps failing it falls back to the manual recovery UI instead of looping.
     * Restart of an already-running preview stays manual by design.
     */
    useEffect(() => {
      /*
       * BUG-AGENT-007 : `serving` (le port répond ET un processus vivant le
       * détient) et NON `ready` — ce dernier agrège le statut manager et le
       * beacon client, et l'événement de port ment (il annonçait 5173 alors que
       * rien n'écoutait).
       */
      const hasServingPreview = previews.some((preview) => preview.serving === true);

      if (hasServingPreview) {
        reopenKickedSessionRef.current = null;
      }

      if (
        previewRunFailed ||
        serverFailure ||
        startOverdue ||
        manualStart ||
        bootEnabled ||
        !shouldKickReopenPreview({
          autoStart,
          hasProject: Boolean(projectId),
          isStartingPreview,
          workspaceStatus,
          hasServingPreview,
        })
      ) {
        return;
      }

      const sessionKey = workspaceStatus?.id ?? 'unknown';

      if (reopenKickedSessionRef.current === sessionKey) {
        return;
      }

      /*
       * Plafond dur, EN PLUS du garde par session. Le garde par session suffit
       * pour un pod qui redémarre, mais pas pour un workspace qui reste
       * `running` en servant un aperçu mort : l'id de session ne change pas, or
       * un remontage du composant remet la ref à zéro. Sans ce plafond, chaque
       * remontage relancerait le serveur — la boucle de redémarrage que le
       * chemin de l'aperçu a déjà connue.
       */
      if (!canKickDeadPreview()) {
        return;
      }

      reopenKickedSessionRef.current = sessionKey;
      void startPreviewServer('reopen');
    }, [
      autoStart,
      projectId,
      isStartingPreview,
      workspaceStatus,
      previews,
      previewRunFailed,
      serverFailure,
      startOverdue,
      manualStart,
      bootEnabled,
      startPreviewServer,
    ]);

    useEffect(() => {
      if (previews.length > 0) {
        bootAttemptsRef.current = 0;
        setManualAttempt(undefined);
        setStartOverdue(false);
      }
    }, [previews.length]);

    const watchBoot =
      bootEnabled || (manualStart && !previews.length && !previewStoppedByUser && !previewRunFailed && !serverFailure);

    // Keep probing after a manual retry, but never turn it into another automatic start.
    useEffect(() => {
      if (!watchBoot) {
        return undefined;
      }

      let tick = 0;
      let overdue = false;

      const busy = () => pendingStart.current || workbenchStore.isPreviewServerStarting();

      const expire = () => {
        setPreviewStatus(
          bootTranslation.current(overdue ? 'idePanels.preview.noPort' : 'idePanels.preview.startExhausted'),
        );
        setPreviewRunFailed(true);
        setIsStartingPreview(false);
        cancelBootTimers.current?.();
      };

      const timeout = window.setTimeout(() => {
        overdue = true;
        setIsRefreshingPorts(false);

        if (busy()) {
          setStartOverdue(true);
        } else {
          expire();
        }
      }, 300000);

      const interval = window.setInterval(() => {
        void workbenchStore.refreshRuntimePorts().catch(() => undefined);

        if (busy()) {
          return;
        }

        if (overdue || bootAttemptsRef.current >= MAX_PREVIEW_BOOT_ATTEMPTS) {
          expire();

          return;
        }

        if (manualAttempt) {
          setIsStartingPreview(false);
          return;
        }

        tick += 1;

        if (tick !== 1 && tick % 2 !== 0) {
          return;
        }

        bootAttemptsRef.current += 1;
        void startPreviewServer(tick % 6 === 0 ? 'autoInstall' : 'auto');
      }, 2500);

      const cancel = () => {
        window.clearInterval(interval);
        window.clearTimeout(timeout);
      };
      cancelBootTimers.current = cancel;

      return cancel;
    }, [projectId, watchBoot, manualAttempt, startPreviewServer]);

    // Observe the mounted document without changing the requested URL or load evidence.
    const previewBase = iframeUrl ? activePreview?.baseUrl : undefined;

    useEffect(() => {
      const frame = iframeRef.current;

      if (!frame || !previewBase || hasStaticPreview) {
        return undefined;
      }

      let listeners: AbortController | undefined;

      const syncAddress = () => {
        const current = currentPreviewAddress(frame, previewBase);

        if (!current) {
          return false;
        }

        setDisplayPath(current.path);
        setAddressInput(current.href);

        return true;
      };

      const observeDocument = () => {
        listeners?.abort();

        if (!syncAddress()) {
          return;
        }

        listeners = new AbortController();

        const options = { signal: listeners.signal };
        const view = frame.contentDocument?.defaultView;
        view?.addEventListener('popstate', syncAddress, options);
        view?.addEventListener('hashchange', syncAddress, options);

        /*
         * pushState and replaceState fire neither event. Observe the browser's
         * entry change when available, otherwise sample the readable document.
         * Never replace the app's history methods.
         */
        const navigation = (view as (Window & { navigation?: EventTarget }) | null | undefined)?.navigation;

        if (navigation?.addEventListener) {
          navigation.addEventListener('currententrychange', syncAddress, options);
        } else {
          const timer = window.setInterval(syncAddress, 350);
          listeners.signal.addEventListener('abort', () => window.clearInterval(timer));
        }
      };

      frame.addEventListener('load', observeDocument);
      observeDocument();

      return () => {
        listeners?.abort();
        frame.removeEventListener('load', observeDocument);
      };
    }, [previewBase, runtimeFrameKey, hasStaticPreview, isDeviceModeOn, showDeviceFrameInPreview]);

    const navigatePreviewHistory = (direction: 'back' | 'forward') => {
      try {
        iframeRef.current?.contentWindow?.history[direction]();
      } catch {
        // Cross-origin previews can block direct history access. In that case the click is safely ignored.
      }
    };

    /*
     * A cross-origin preview (external URL) blocks contentWindow.history access,
     * so Back/Forward would silently no-op. Detect that and disable the controls
     * with an explanatory tooltip instead of pretending they work.
     */
    const previewHistoryUnavailable = useMemo(() => {
      if (typeof window === 'undefined' || !iframeUrl) {
        return false;
      }

      try {
        return new URL(iframeUrl, window.location.href).origin !== window.location.origin;
      } catch {
        return false;
      }
    }, [iframeUrl]);

    const resolveAddressInput = () => {
      if (!activePreview) {
        return;
      }

      const isHttpUrl = /^https?:\/\//i.test(addressInput.trim() || '/');
      const resolution = resolvePreviewAddress(addressInput, activePreview.baseUrl);

      if (!resolution.iframeUrl) {
        setAddressDraft(undefined);
        inputRef.current?.blur();

        return;
      }

      const frame = iframeRef.current;
      const current = currentPreviewAddress(frame, activePreview.baseUrl);

      // Enter can explicitly request the original address after an internal navigation.
      if (
        frame &&
        current &&
        !resolution.crossOrigin &&
        resolution.iframeUrl === iframeUrl &&
        current.href !== iframeUrl
      ) {
        frame.src = resolution.iframeUrl;
      }

      setAddressDraft(undefined);
      setNavigation({ endpoint, url: resolution.iframeUrl });
      setAddressInput(resolution.addressInput);

      /*
       * Only persist same-origin paths. resolvePreviewAddress returns
       * displayPath === undefined for cross-origin navigations so the full external
       * URL never leaks into the persisted previewPath and corrupts the restored
       * address after a reload.
       */
      if (resolution.displayPath !== undefined) {
        setDisplayPath(resolution.displayPath);
      }

      if (!isHttpUrl) {
        setPreviewNetworkEvents((events) =>
          [
            {
              method: 'GET',
              url: resolution.iframeUrl,
              status: 'navigated',
              source: 'address-bar',
            },
            ...events,
          ].slice(0, 80),
        );
      }

      inputRef.current?.blur();
    };

    useEffect(() => {
      if (!activePreview || !iframeUrl) {
        setPreviewFrameLoaded(false);
        setLoadedPreview(undefined);

        return;
      }

      setPreviewFrameLoaded(false);
      setLoadedPreview(undefined);
    }, [activePreview?.baseUrl, activePreview?.port, iframeUrl]);

    const toggleFullscreen = async () => {
      if (!isFullscreen && containerRef.current) {
        await containerRef.current.requestFullscreen();
      } else if (document.fullscreenElement) {
        await document.exitFullscreen();
      }
    };

    useEffect(() => {
      const handleFullscreenChange = () => {
        setIsFullscreen(!!document.fullscreenElement);
      };

      document.addEventListener('fullscreenchange', handleFullscreenChange);

      return () => {
        document.removeEventListener('fullscreenchange', handleFullscreenChange);
      };
    }, []);

    const toggleDeviceMode = () => {
      setIsDeviceModeOn((prev) => !prev);
    };

    const startResizing = (e: React.PointerEvent, side: ResizeSide) => {
      if (!isDeviceModeOn) {
        return;
      }

      const target = e.currentTarget as HTMLElement;
      target.setPointerCapture(e.pointerId);

      document.body.style.userSelect = 'none';
      document.body.style.cursor = 'ew-resize';

      resizingState.current = {
        isResizing: true,
        side,
        startX: e.clientX,
        startWidthPercent: widthPercent,
        windowWidth: window.innerWidth,
        pointerId: e.pointerId,
      };
      setIsResizing(true);
    };

    const ResizeHandle = ({ side }: { side: ResizeSide }) => {
      if (!side) {
        return null;
      }

      return (
        <div
          className={`resize-handle-${side}`}
          onPointerDown={(e) => startResizing(e, side)}
          style={{
            position: 'absolute',
            top: 0,
            ...(side === 'left' ? { left: 0, marginLeft: '-7px' } : { right: 0, marginRight: '-7px' }),
            width: '15px',
            height: '100%',
            cursor: 'ew-resize',
            background: 'var(--bolt-elements-background-depth-4, var(--vc-ide-bg-hover))',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            transition: 'background 0.2s',
            userSelect: 'none',
            touchAction: 'none',
            zIndex: 10,
          }}
          onMouseOver={(e) =>
            (e.currentTarget.style.background = 'var(--bolt-elements-background-depth-4, var(--vc-ide-bg-hover))')
          }
          onMouseOut={(e) =>
            (e.currentTarget.style.background = 'var(--bolt-elements-background-depth-3, var(--vc-ide-bg-card))')
          }
          title={t('idePanels.preview.resizeWidth')}
        >
          <GripIcon />
        </div>
      );
    };

    useEffect(() => {
      // Skip if not in device mode
      if (!isDeviceModeOn) {
        return;
      }

      const handlePointerMove = (e: PointerEvent) => {
        const state = resizingState.current;

        if (!state.isResizing || e.pointerId !== state.pointerId) {
          return;
        }

        const dx = e.clientX - state.startX;
        const dxPercent = (dx / state.windowWidth) * 100 * SCALING_FACTOR;

        let newWidthPercent = state.startWidthPercent;

        if (state.side === 'right') {
          newWidthPercent = state.startWidthPercent + dxPercent;
        } else if (state.side === 'left') {
          newWidthPercent = state.startWidthPercent - dxPercent;
        }

        // Limit width percentage between 10% and 90%
        newWidthPercent = Math.max(10, Math.min(newWidthPercent, 90));

        // Force a synchronous update to ensure the UI reflects the change immediately
        setWidthPercent(newWidthPercent);

        // Calculate and update the actual pixel width
        if (containerRef.current) {
          const containerWidth = containerRef.current.clientWidth;
          const newWidth = Math.round((containerWidth * newWidthPercent) / 100);
          setCurrentWidth(newWidth);

          // Apply the width directly to the container for immediate feedback
          const previewContainer = containerRef.current.querySelector('div[style*="width"]');

          if (previewContainer) {
            (previewContainer as HTMLElement).style.width = `${newWidthPercent}%`;
          }
        }
      };

      const handlePointerUp = (e: PointerEvent) => {
        const state = resizingState.current;

        if (!state.isResizing || e.pointerId !== state.pointerId) {
          return;
        }

        // Find all resize handles
        const handles = document.querySelectorAll('.resize-handle-left, .resize-handle-right');

        // Release pointer capture from any handle that has it
        handles.forEach((handle) => {
          if ((handle as HTMLElement).hasPointerCapture?.(e.pointerId)) {
            (handle as HTMLElement).releasePointerCapture(e.pointerId);
          }
        });

        // Reset state
        resizingState.current = {
          ...resizingState.current,
          isResizing: false,
          side: null,
          pointerId: null,
        };
        setIsResizing(false);

        document.body.style.userSelect = '';
        document.body.style.cursor = '';
      };

      // Add event listeners
      document.addEventListener('pointermove', handlePointerMove, { passive: false });
      document.addEventListener('pointerup', handlePointerUp);
      document.addEventListener('pointercancel', handlePointerUp);

      // Define cleanup function
      function cleanupResizeListeners() {
        document.removeEventListener('pointermove', handlePointerMove);
        document.removeEventListener('pointerup', handlePointerUp);
        document.removeEventListener('pointercancel', handlePointerUp);

        // Release any lingering pointer captures
        if (resizingState.current.pointerId !== null) {
          const handles = document.querySelectorAll('.resize-handle-left, .resize-handle-right');
          handles.forEach((handle) => {
            if ((handle as HTMLElement).hasPointerCapture?.(resizingState.current.pointerId!)) {
              (handle as HTMLElement).releasePointerCapture(resizingState.current.pointerId!);
            }
          });

          // Reset state
          resizingState.current = {
            ...resizingState.current,
            isResizing: false,
            side: null,
            pointerId: null,
          };
          setIsResizing(false);

          document.body.style.userSelect = '';
          document.body.style.cursor = '';
        }
      }

      // Return the cleanup function
      // eslint-disable-next-line consistent-return
      return cleanupResizeListeners;
    }, [isDeviceModeOn, SCALING_FACTOR]);

    useEffect(() => {
      const handleWindowResize = () => {
        // Update the window width in the resizing state
        resizingState.current.windowWidth = window.innerWidth;

        // Update the current width in pixels
        if (containerRef.current && isDeviceModeOn) {
          const containerWidth = containerRef.current.clientWidth;
          setCurrentWidth(Math.round((containerWidth * widthPercent) / 100));
        }
      };

      window.addEventListener('resize', handleWindowResize);

      // Initial calculation of current width
      if (containerRef.current && isDeviceModeOn) {
        const containerWidth = containerRef.current.clientWidth;
        setCurrentWidth(Math.round((containerWidth * widthPercent) / 100));
      }

      return () => {
        window.removeEventListener('resize', handleWindowResize);
      };
    }, [isDeviceModeOn, widthPercent]);

    // Update current width when device mode is toggled
    useEffect(() => {
      if (containerRef.current && isDeviceModeOn) {
        const containerWidth = containerRef.current.clientWidth;
        setCurrentWidth(Math.round((containerWidth * widthPercent) / 100));
      }
    }, [isDeviceModeOn]);

    const GripIcon = () => (
      <div
        style={{
          display: 'flex',
          justifyContent: 'center',
          alignItems: 'center',
          height: '100%',
          pointerEvents: 'none',
        }}
      >
        <div
          style={{
            color: 'var(--bolt-elements-textSecondary, var(--vc-ide-text-secondary))',
            fontSize: '10px',
            lineHeight: '5px',
            userSelect: 'none',
            marginLeft: '1px',
          }}
        >
          ••• •••
        </div>
      </div>
    );

    const previewWindowTarget = (baseUrl: string) => {
      const match = baseUrl.match(/^https?:\/\/([^.]+)\.local-credentialless\.webcontainer-api\.io/);

      if (!match) {
        return { id: encodeURIComponent(baseUrl), url: baseUrl };
      }

      return { id: match[1], url: `/webcontainer/preview/${match[1]}` };
    };

    const openInNewWindow = (size: WindowSize) => {
      if (activePreview?.baseUrl) {
        const previewTarget = previewWindowTarget(activePreview.baseUrl);
        const previewUrl = previewTarget.url;

        // Adjust dimensions for landscape mode if applicable
        let width = size.width;
        let height = size.height;

        if (isLandscape && (size.frameType === 'mobile' || size.frameType === 'tablet')) {
          // Swap width and height for landscape mode
          width = size.height;
          height = size.width;
        }

        // Create a window with device frame if enabled
        if (showDeviceFrame && size.hasFrame) {
          // Calculate frame dimensions
          const frameWidth = size.frameType === 'mobile' ? (isLandscape ? 120 : 40) : 60; // Width padding on each side
          const frameHeight = size.frameType === 'mobile' ? (isLandscape ? 80 : 80) : isLandscape ? 60 : 100; // Height padding on top and bottom

          // Create a window with the correct dimensions first
          const newWindow = window.open(
            '',
            '_blank',
            `width=${width + frameWidth},height=${height + frameHeight + 40},menubar=no,toolbar=no,location=no,status=no`,
          );

          if (!newWindow) {
            console.error('Failed to open new window');
            toast.error(t('idePanels.preview.popupBlocked'));

            return;
          }

          // Create the HTML content for the frame
          const frameColor = getThemeColor('--vc-ide-bg-hover', '#111827');
          const frameDetailColor = getThemeColor('--vc-ide-bg-app', '#111827');
          const previewBackground = getThemeColor('--vc-ide-bg-panel', '#f6f8fb');
          const previewTextColor = getThemeColor('--vc-ide-text-primary', '#111827');
          const previewShadow = getThemeColor('--vc-ui-shadow-xl', '0 10px 30px rgb(15 23 42 / 0.16)');
          const frameRadius = size.frameType === 'mobile' ? '36px' : '20px';

          const framePadding =
            size.frameType === 'mobile'
              ? isLandscape
                ? '40px 60px'
                : '40px 20px'
              : isLandscape
                ? '30px 50px'
                : '50px 30px';

          // Position notch and home button based on orientation
          const notchTop = isLandscape ? '50%' : '20px';
          const notchLeft = isLandscape ? '30px' : '50%';
          const notchTransform = isLandscape ? 'translateY(-50%)' : 'translateX(-50%)';
          const notchWidth = isLandscape ? '8px' : size.frameType === 'mobile' ? '60px' : '80px';
          const notchHeight = isLandscape ? (size.frameType === 'mobile' ? '60px' : '80px') : '8px';

          const homeBottom = isLandscape ? '50%' : '15px';
          const homeRight = isLandscape ? '30px' : '50%';
          const homeTransform = isLandscape ? 'translateY(50%)' : 'translateX(50%)';
          const homeWidth = isLandscape ? '4px' : '40px';
          const homeHeight = isLandscape ? '40px' : '4px';

          // Create HTML content for the wrapper page
          const htmlContent = `
            <!DOCTYPE html>
            <html lang="${activeLanguage.startsWith('fr') ? 'fr' : 'en'}">
            <head>
              <meta charset="utf-8">
              <title>${escapeHtml(t('idePanels.preview.popupTitle', { device: size.name }))}</title>
              <style>
                body {
                  margin: 0;
                  padding: 0;
                  display: flex;
                  justify-content: center;
                  align-items: center;
                  height: 100vh;
                  background: ${previewBackground};
                  overflow: hidden;
                  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
                }
                
                .device-container {
                  position: relative;
                }
                
                .device-name {
                  position: absolute;
                  top: -30px;
                  left: 0;
                  right: 0;
                  text-align: center;
                  font-size: 14px;
                  color: ${previewTextColor};
                }
                
                .device-frame {
                  position: relative;
                  border-radius: ${frameRadius};
                  background: ${frameColor};
                  padding: ${framePadding};
                  box-shadow: ${previewShadow};
                  overflow: hidden;
                }
                
                /* Notch */
                .device-frame:before {
                  content: '';
                  position: absolute;
                  top: ${notchTop};
                  left: ${notchLeft};
                  transform: ${notchTransform};
                  width: ${notchWidth};
                  height: ${notchHeight};
                  background: ${frameDetailColor};
                  border-radius: 4px;
                  z-index: 2;
                }
                
                /* Home button */
                .device-frame:after {
                  content: '';
                  position: absolute;
                  bottom: ${homeBottom};
                  right: ${homeRight};
                  transform: ${homeTransform};
                  width: ${homeWidth};
                  height: ${homeHeight};
                  background: ${frameDetailColor};
                  border-radius: 50%;
                  z-index: 2;
                }
                
                iframe {
                  border: none;
                  width: ${width}px;
                  height: ${height}px;
                  background: white;
                  display: block;
                }
              </style>
            </head>
            <body>
              <div class="device-container">
                <div class="device-name">${size.name} ${isLandscape ? '(Landscape)' : '(Portrait)'}</div>
                <div class="device-frame">
                  <iframe src="${previewUrl}" sandbox="allow-scripts allow-forms allow-popups allow-modals allow-storage-access-by-user-activation allow-same-origin" allow="cross-origin-isolated"></iframe>
                </div>
              </div>
            </body>
            </html>
          `;

          // Write the HTML content to the new window
          newWindow.document.open();
          newWindow.document.write(htmlContent);
          newWindow.document.close();
        } else {
          // Standard window without frame
          const newWindow = window.open(
            previewUrl,
            '_blank',
            `width=${width},height=${height},menubar=no,toolbar=no,location=no,status=no`,
          );

          if (newWindow) {
            newWindow.focus();
          }
        }
      }
    };

    const openInNewTab = () => {
      if (activePreview?.baseUrl) {
        /*
         * noopener,noreferrer: the preview runs untrusted user/AI-generated code —
         * deny it window.opener access to this origin and strip the Referer.
         */
        const current = currentPreviewAddress(iframeRef.current, activePreview.baseUrl);
        window.open(current?.href ?? activePreview.baseUrl, '_blank', 'noopener,noreferrer');
      }
    };

    // Function to get the correct frame padding based on orientation
    const getFramePadding = useCallback(() => {
      if (!selectedWindowSize) {
        return '40px 20px';
      }

      const isMobile = selectedWindowSize.frameType === 'mobile';

      if (isLandscape) {
        // Increase horizontal padding in landscape mode to ensure full device frame is visible
        return isMobile ? '40px 60px' : '30px 50px';
      }

      return isMobile ? '40px 20px' : '50px 30px';
    }, [isLandscape, selectedWindowSize]);

    // Function to get the scale factor for the device frame
    const getDeviceScale = useCallback(() => {
      // Always return 1 to ensure the device frame is shown at its exact size
      return 1;
    }, [isLandscape, selectedWindowSize, widthPercent]);

    // Update the device scale when needed
    useEffect(() => {
      /*
       * Intentionally disabled - we want to maintain scale of 1
       * No dynamic scaling to ensure device frame matches external window exactly
       */
      // Intentionally empty cleanup function - no cleanup needed
      return () => {
        // No cleanup needed
      };
    }, [isDeviceModeOn, showDeviceFrameInPreview, getDeviceScale, isLandscape, selectedWindowSize]);

    const getThemeColor = useCallback((token: string, fallback: string) => {
      const value = window.getComputedStyle(document.documentElement).getPropertyValue(token).trim();

      return value || fallback;
    }, []);

    // Effect to handle color scheme changes
    useEffect(() => {
      const darkModeMediaQuery = window.matchMedia('(prefers-color-scheme: dark)');

      const handleColorSchemeChange = () => {
        // Force a re-render when color scheme changes
        if (showDeviceFrameInPreview) {
          setShowDeviceFrameInPreview(true);
        }
      };

      darkModeMediaQuery.addEventListener('change', handleColorSchemeChange);

      return () => {
        darkModeMediaQuery.removeEventListener('change', handleColorSchemeChange);
      };
    }, [showDeviceFrameInPreview]);

    useEffect(() => {
      const handleMessage = (event: MessageEvent) => {
        /*
         * Ignore messages from anything other than our preview iframe, and any
         * payload that isn't a structured message (extensions/libraries spam
         * postMessage with strings/null that would throw on `.type`).
         */
        if (workbenchStore.previewStoppedByUser.get() || event.source !== iframeRef.current?.contentWindow) {
          return;
        }

        if (!event.data || typeof event.data !== 'object') {
          return;
        }

        /*
         * WindowProxy survives navigation: source alone cannot reject a queued
         * message from the previous preview origin. Opaque srcdoc frames use null.
         */
        const frame = iframeRef.current;

        if (!frame || frame.src === 'about:blank') {
          return;
        }

        try {
          const expectedOrigin = frame.srcdoc ? 'null' : new URL(frame.src, window.location.href).origin;

          if (event.origin !== expectedOrigin) {
            return;
          }
        } catch {
          return;
        }

        /*
         * Inspector selection/hover events (INSPECTOR_CLICK / HOVER / LEAVE) are
         * owned exclusively by the Inspector component, which offsets the rect
         * into page coordinates. Skip them here to avoid double-handling and
         * storing un-offset coordinates.
         */
        if (!shouldPreviewHandleInspectorMessage(event.data.type)) {
          return;
        }

        if (event.data.type === 'PREVIEW_CONTENT_VISIBLE') {
          // This annotation is never used as a save receipt or a successful build.
          if (
            !previewDocumentErrorRef.current &&
            !frame.srcdoc &&
            workbenchStore.previewServerState.get().status !== 'error'
          ) {
            visibleFrame.current = frame;
            setLoadedPreview((load) =>
              load?.frame === frame && load.provisional ? { ...load, provisional: false } : load,
            );
            lastContentAt.current = new Date();
          }

          return;
        }

        if (event.data.type === 'INSPECTOR_READY') {
          if (iframeRef.current?.contentWindow) {
            iframeRef.current.contentWindow.postMessage(
              {
                type: 'INSPECTOR_ACTIVATE',
                active: isInspectorMode,
              },
              '*',
            );
          }
        } else if (event.data.type === 'PREVIEW_ERROR') {
          const rawFilename = typeof event.data.filename === 'string' ? event.data.filename : '';
          const lineno = typeof event.data.lineno === 'number' ? event.data.lineno : undefined;
          const filename = rawFilename ? ` (${rawFilename}:${lineno ?? '?'})` : '';

          const message =
            event.data.source === 'vite'
              ? t('idePanels.preview.compilationFailed')
              : t('idePanels.preview.runtimeError', {
                  message: event.data.message ?? t('idePanels.preview.unknownError'),
                  location: filename,
                });

          previewDocumentErrorRef.current = message;
          setPreviewStatus(message);
          setIsStartingPreview(false);

          const resolvedPath = rawFilename ? resolvePreviewSourcePath(rawFilename) : undefined;
          const source = resolvedPath && lineno ? { path: resolvedPath, line: lineno } : undefined;
          setReportedPreviewError({ source });
          setPreviewConsoleEvents((events) =>
            [
              {
                level: 'error',
                message,
                source,
              },
              ...events,
            ].slice(0, 120),
          );
          workbenchStore.appendWorkspaceLog(message);

          if (event.data.stack) {
            setPreviewConsoleEvents((events) =>
              [
                {
                  level: 'trace',
                  message: String(event.data.stack),
                },
                ...events,
              ].slice(0, 120),
            );
            workbenchStore.appendWorkspaceLog(String(event.data.stack));
          }
        } else if (event.data.type === 'PREVIEW_UNHANDLED_REJECTION') {
          const message = t('idePanels.preview.unhandledRejection', {
            message: event.data.message ?? t('idePanels.preview.unknownError'),
          });
          setReportedPreviewError({});
          previewDocumentErrorRef.current = message;
          setPreviewStatus(message);
          setIsStartingPreview(false);
          setPreviewConsoleEvents((events) =>
            [
              {
                level: 'error',
                message,
              },
              ...events,
            ].slice(0, 120),
          );
          workbenchStore.appendWorkspaceLog(message);

          if (event.data.stack) {
            setPreviewConsoleEvents((events) =>
              [
                {
                  level: 'trace',
                  message: String(event.data.stack),
                },
                ...events,
              ].slice(0, 120),
            );
            workbenchStore.appendWorkspaceLog(String(event.data.stack));
          }
        } else if (event.data.type === 'PREVIEW_BLANK') {
          /*
           * The injected reporter detected a served page whose SPA root never
           * mounted (blank white screen). Surface it clearly instead of leaving a
           * silent blank, and auto-reload the frame ONCE — by then the agent's
           * serve-time entry repair has re-injected the missing entry script.
           */
          const message = t('idePanels.preview.blankPage');
          setPreviewConsoleEvents((events) => [{ level: 'warn', message }, ...events].slice(0, 120));
          workbenchStore.appendWorkspaceLog(message);

          if (!blankRecoveredRef.current) {
            blankRecoveredRef.current = true;
            reloadPreview('blank-preview:auto-recover');
          }

          previewDocumentErrorRef.current = message;
          setPreviewStatus(message);
          setReportedPreviewError({});
        }
      };

      window.addEventListener('message', handleMessage);

      return () => window.removeEventListener('message', handleMessage);
    }, [isInspectorMode, reloadPreview, t]);

    const toggleInspectorMode = () => {
      const newInspectorMode = !isInspectorMode;
      setIsInspectorMode(newInspectorMode);
      setDevToolsOpen(true);
      setActiveDevToolsTab('elements');

      if (iframeRef.current?.contentWindow) {
        iframeRef.current.contentWindow.postMessage(
          {
            type: 'INSPECTOR_ACTIVATE',
            active: newInspectorMode,
          },
          '*',
        );
      }
    };

    /*
     * P11 — capture the live preview and store it as the project thumbnail that
     * the Dashboard/Projects cards render. Uses the Screen Capture API (the only
     * real in-browser capture of the cross-origin preview) and PUTs the PNG to a
     * signed object-storage URL. Silently no-ops when object storage is disabled.
     */
    const captureThumbnail = useCallback(async () => {
      const iframe = iframeRef.current;

      if (!iframe || !projectId || capturingThumbnail) {
        return;
      }

      setCapturingThumbnail(true);

      try {
        const stored = await captureAndUploadThumbnail(projectId, iframe);

        if (stored) {
          toast.success(t('idePanels.preview.thumbnailSaved'));
        } else {
          toast.info(t('idePanels.preview.thumbnailStorageDisabled'));
        }
      } catch (error) {
        // A user cancelling the screen-share picker throws NotAllowedError — stay quiet.
        if (error instanceof DOMException && (error.name === 'NotAllowedError' || error.name === 'AbortError')) {
          return;
        }

        toast.error(t('idePanels.preview.thumbnailFailed'));
      } finally {
        setCapturingThumbnail(false);
      }
    }, [projectId, capturingThumbnail, t]);

    useEffect(() => () => window.clearTimeout(upstreamTimer.current), [runtimeFrameKey, previewStoppedByUser]);

    const failUpstream = useCallback(() => {
      if (workbenchStore.previewStoppedByUser.get() || (iframeRef.current && protectedFrame(iframeRef.current))) {
        return;
      }

      window.clearTimeout(upstreamTimer.current);
      setPreviewFrameLoaded(false);
      setLoadedPreview(undefined);
      setIsStartingPreview(false);
      setUpstreamFailed(true);
    }, [protectedFrame]);

    /*
     * A lost process can leave an advertised port without another iframe event.
     * Bound this wait independently of reloads and port object replacement.
     */
    const upstreamDown =
      activePreview?.serving === false || (activePreview?.ready === false && activePreview.serving !== true);
    useEffect(() => {
      if (!iframeUrl || !upstreamDown || upstreamFailed) {
        return undefined;
      }

      const timeout = window.setTimeout(failUpstream, 20000);

      return () => window.clearTimeout(timeout);
    }, [iframeUrl, upstreamDown, upstreamFailed, failUpstream, projectId]);

    // Only a fresh positive probe may reattach the failed frame automatically.
    const liveProbe = activePreview?.serving ?? activePreview?.ready;
    useEffect(() => {
      if (liveProbe && !workbenchStore.previewStoppedByUser.get()) {
        setUpstreamFailed(false);
        previewLoadRetryRef.current = 0;
      }
    }, [liveProbe]);

    /*
     * A confirmed frame supersedes the start that preceded its load. An older
     * document cannot clear a later retry's failure, even on a repeated running
     * signal. Server and in-page diagnostics have their own lifecycle.
     */
    useEffect(() => {
      if (
        !loadedPreview?.attempt ||
        loadedPreview.frame !== iframeRef.current ||
        loadedPreview.provisional ||
        loadedPreview.attempt !== latestStart.current ||
        !activePreview ||
        !liveProbe ||
        previewServerState.status !== 'running' ||
        loadedPreview.port !== activePreview.port ||
        loadedPreview.workspaceId !== workspaceStatus?.id ||
        loadedPreview.url !== iframeUrl ||
        (iframeUrl !== activePreview.baseUrl && !iframeUrl?.startsWith(`${activePreview.baseUrl}/`))
      ) {
        return;
      }

      latestStart.current = undefined;
      pendingStart.current = undefined;
      setIsStartingPreview(false);
      setPreviewRunFailed(false);
      setPreviewStatus(previewDocumentErrorRef.current ?? bootTranslation.current('idePanels.preview.rendered'));
    }, [loadedPreview, activePreview, liveProbe, previewServerState.status, workspaceStatus?.id, iframeUrl]);

    const recordPreviewLoad = useCallback(
      (url?: string) => {
        if (workbenchStore.previewStoppedByUser.get()) {
          return;
        }

        const targetUrl = url ?? iframeRef.current?.src ?? visiblePreviewUrl;

        const frame = iframeRef.current;

        if (!frame || !targetUrl || targetUrl === 'about:blank' || iframeRef.current?.src === 'about:blank') {
          return;
        }

        /*
         * The cross-origin preview iframe fires onLoad even for HTTP 5xx bodies,
         * so a "load" that lands while the runtime still reports the port as
         * not-ready is almost certainly the proxy's transient 502 holding page.
         * Don't dismiss the loading overlay on it — schedule a bounded
         * auto-reload (through about:blank) until a real render arrives.
         */
        const decision = decidePreviewLoadOutcome({
          attempt: previewLoadRetryRef.current,
          ready: activePreview?.ready,
          serving: activePreview?.serving,
          erroredLoad: false,
        });
        previewLoadRetryRef.current = decision.nextAttempt;

        if (!decision.treatAsRendered) {
          setPreviewNetworkEvents((events) =>
            [
              {
                method: 'GET',
                url: targetUrl,
                status: 'upstream-not-ready',
                source: 'iframe',
              },
              ...events,
            ].slice(0, 80),
          );

          if (decision.scheduleReload) {
            setPreviewStatus(previewDocumentErrorRef.current ?? t('idePanels.preview.serverStartingRetry'));

            if (upstreamTimer.current !== undefined) {
              window.clearTimeout(upstreamTimer.current);
            }

            upstreamTimer.current = window.setTimeout(() => {
              upstreamTimer.current = undefined;

              if (iframeRef.current === frame) {
                reloadPreview('upstream-retry');
              }
            }, 1500);
          } else {
            failUpstream();
          }

          return;
        }

        previewLoadRetryRef.current = 0;
        window.clearTimeout(upstreamTimer.current);
        setPreviewNetworkEvents((events) =>
          [
            {
              method: 'GET',
              url: targetUrl,
              status: 'loaded',
              source: 'iframe',
            },
            ...events,
          ].slice(0, 80),
        );

        // A zero or unavailable responseStatus is opaque. Never infer a 502 from ready alone.
        const timings = (performance.getEntriesByName?.(frame.src, 'resource') ?? []) as PerformanceResourceTiming[];

        const matches = timings.filter(
          (entry) => entry.initiatorType === 'iframe' && entry.startTime >= frameTiming.since,
        );
        frameTiming.since = performance.now();

        const edge = pendingReady.current;
        pendingReady.current = undefined;

        const gatewayFailure = matches.length === 1 && matches[0].responseStatus === 502;

        const readyBeforeLoad =
          gatewayFailure &&
          activePreview?.ready === true &&
          edge?.frame === frame &&
          edge.attempt === latestStart.current &&
          matches[0].startTime <= edge.at;

        setPreviewFrameLoaded(true);
        setLoadedPreview({
          gatewayFailure,
          readyBeforeLoad,
          url: targetUrl,
          frame,
          provisional: (activePreview?.ready === false || readyBeforeLoad) && visibleFrame.current !== frame,
          port: activePreview?.port,
          workspaceId: workspaceStatus?.id,
          attempt: latestStart.current,
        });
        setIsStartingPreview(false);

        // Browsers also emit load for inaccessible frames and HTTP errors.
        setPreviewStatus(previewDocumentErrorRef.current ?? t('idePanels.preview.rendered'));
      },
      [
        failUpstream,
        frameTiming,
        activePreview?.port,
        activePreview?.ready,
        activePreview?.serving,
        workspaceStatus?.id,
        reloadPreview,
        visiblePreviewUrl,
        t,
      ],
    );

    const handlePreviewFrameError = useCallback(() => {
      if (workbenchStore.previewStoppedByUser.get()) {
        return;
      }

      /*
       * The browser only fires `error` for network-level frame failures
       * (DNS/connection reset) — an HTTP 5xx still fires `load`. Treat it as a
       * transient upstream failure worth a bounded auto-reload rather than a
       * finished render, so the overlay stays up and the frame self-heals once
       * the dev server is reachable.
       */
      const decision = decidePreviewLoadOutcome({
        attempt: previewLoadRetryRef.current,
        ready: activePreview?.ready,
        serving: activePreview?.serving,
        erroredLoad: true,
      });
      previewLoadRetryRef.current = decision.nextAttempt;

      if (decision.scheduleReload) {
        const frame = iframeRef.current;
        setPreviewStatus(previewDocumentErrorRef.current ?? t('idePanels.preview.serverUnreachableRetry'));

        if (upstreamTimer.current !== undefined) {
          window.clearTimeout(upstreamTimer.current);
        }

        upstreamTimer.current = window.setTimeout(() => {
          upstreamTimer.current = undefined;

          if (iframeRef.current === frame) {
            reloadPreview('upstream-error-retry');
          }
        }, 1500);
      } else {
        failUpstream();
      }
    }, [failUpstream, activePreview?.ready, activePreview?.serving, reloadPreview, t]);

    const previewViewportWidth = isDeviceModeOn
      ? showDeviceFrameInPreview
        ? '100%'
        : `${widthPercent}%`
      : previewDevice === 'tablet'
        ? 'min(768px, 100%)'
        : previewDevice === 'mobile'
          ? 'min(390px, 100%)'
          : previewDevice === 'custom'
            ? 'min(520px, 100%)'
            : '100%';

    const failedRunWithFrame = Boolean(activePreview && (previewServerState.status === 'error' || previewRunFailed));
    const showPreviewWarning = !previewStoppedByUser && (reportedPreviewError || failedRunWithFrame);

    const inspectToCodeHint = selectedPreviewElement
      ? t('idePanels.preview.inspectSelected')
      : t('idePanels.preview.inspectHint');

    return (
      <div ref={containerRef} className="bolt-project-webview-tool w-full h-full flex flex-col relative">
        {isPortDropdownOpen && (
          <div
            className="z-iframe-overlay w-full h-full absolute"
            aria-hidden="true"
            onClick={() => setIsPortDropdownOpen(false)}
          />
        )}
        {activePreview && previewServerState.status === 'running' && !reportedPreviewError && !previewRunFailed ? (
          <PreviousPreviewFailure language={activeLanguage} onRetry={relancerLeDemarrage} />
        ) : null}
        <div className={`bolt-project-webview-toolbar ${styles.toolbar}`}>
          <div className="bolt-preview-toolbar-tools flex items-center gap-1">
            <IconButton
              icon="i-ph:arrow-left"
              onClick={() => navigatePreviewHistory('back')}
              disabled={previewHistoryUnavailable}
              title={
                previewHistoryUnavailable ? t('idePanels.preview.historyUnavailable') : t('idePanels.preview.back')
              }
            />
            <IconButton
              icon="i-ph:arrow-right"
              onClick={() => navigatePreviewHistory('forward')}
              disabled={previewHistoryUnavailable}
              title={
                previewHistoryUnavailable ? t('idePanels.preview.historyUnavailable') : t('idePanels.preview.forward')
              }
            />
            <IconButton
              icon="i-ph:arrow-clockwise"
              onClick={() => reloadPreview()}
              title={t('idePanels.preview.refresh')}
            />
            <IconButton
              icon="i-ph:selection"
              onClick={() => setIsSelectionMode(!isSelectionMode)}
              className={isSelectionMode ? 'bg-bolt-elements-background-depth-3' : ''}
              title={isSelectionMode ? t('idePanels.preview.disableSelection') : t('idePanels.preview.selectArea')}
            />
            <IconButton
              icon={capturingThumbnail ? 'i-ph:circle-notch animate-spin' : 'i-ph:camera'}
              onClick={() => void captureThumbnail()}
              disabled={capturingThumbnail || !activePreview || !projectId}
              title={t('idePanels.preview.captureThumbnail')}
            />
          </div>

          <div
            className="bolt-preview-addressbar flex-grow flex items-center gap-1 bg-bolt-elements-preview-addressBar-background border border-bolt-elements-borderColor text-bolt-elements-preview-addressBar-text rounded-full px-1 py-1 text-sm hover:bg-bolt-elements-preview-addressBar-backgroundHover hover:focus-within:bg-bolt-elements-preview-addressBar-backgroundActive focus-within:bg-bolt-elements-preview-addressBar-backgroundActive focus-within-border-bolt-elements-borderColorActive focus-within:text-bolt-elements-preview-addressBar-textActive"
            data-edition={adresseEnEdition ? 'true' : 'false'}
          >
            <PortDropdown
              activePreviewIndex={Math.max(normalizedActivePreviewIndex, 0)}
              setActivePreviewIndex={setActivePreviewIndex}
              isDropdownOpen={isPortDropdownOpen}
              setHasSelectedPreview={(value) => (hasSelectedPreview.current = value)}
              setIsDropdownOpen={setIsPortDropdownOpen}
              previews={previews}
            />
            <button
              type="button"
              className="bolt-preview-url-text"
              aria-label={t('idePanels.preview.url')}
              disabled={!activePreview}
              onClick={() => {
                setAdresseEnEdition(true);
                window.requestAnimationFrame(() => inputRef.current?.focus());
              }}
            >
              {addressInput}
            </button>
            <input
              title={t('idePanels.preview.url')}
              aria-label={t('idePanels.preview.url')}
              data-vc-tooltip={t('idePanels.preview.url')}
              ref={inputRef}
              className="w-full bg-transparent outline-none"
              type="text"
              value={addressInput}
              onChange={(event) => {
                setAddressDraft(event.target.value);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  resolveAddressInput();
                }
              }}
              onFocus={() => setAdresseEnEdition(true)}
              onBlur={() => {
                setAddressDraft(undefined);
                setAdresseEnEdition(false);
              }}
              disabled={!activePreview}
            />
            <button
              type="button"
              className="bolt-preview-toolbar-button bolt-preview-copy-url"
              disabled={!visiblePreviewUrl}
              onClick={() => void copyPreviewUrl()}
              title={t('idePanels.preview.copyUrl')}
              aria-label={t('idePanels.preview.copyUrl')}
              data-vc-tooltip={t('idePanels.preview.copyUrl')}
            >
              <span className="i-ph:copy" aria-hidden />
              <span>{t('idePanels.preview.copy')}</span>
            </button>
          </div>

          <div className="bolt-preview-toolbar-tools flex items-center gap-1">
            <select
              aria-label={t('idePanels.preview.device')}
              value={previewDevice}
              onChange={(event) => onPreviewDeviceChange?.(event.currentTarget.value as PreviewDevice)}
              className="h-8 rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 px-2 text-xs text-bolt-elements-textPrimary outline-none focus-visible:ring-2 focus-visible:ring-[var(--vc-ide-accent-action)]"
            >
              <option value="desktop">{t('idePanels.preview.desktop')}</option>
              <option value="tablet">{t('idePanels.preview.tablet')}</option>
              <option value="mobile">{t('idePanels.preview.mobile')}</option>
              <option value="custom">{t('idePanels.preview.customWidth')}</option>
            </select>
            <IconButton
              icon="i-ph:devices"
              onClick={toggleDeviceMode}
              title={isDeviceModeOn ? t('idePanels.preview.responsiveMode') : t('idePanels.preview.deviceMode')}
            />

            {expoUrl && (
              <IconButton
                icon="i-ph:qr-code"
                onClick={() => setIsExpoQrModalOpen(true)}
                title={t('idePanels.preview.showQr')}
              />
            )}

            <ExpoQrModal open={isExpoQrModalOpen} onClose={() => setIsExpoQrModalOpen(false)} />

            {isDeviceModeOn && (
              <>
                <IconButton
                  icon="i-ph:device-rotate"
                  onClick={() => setIsLandscape(!isLandscape)}
                  title={isLandscape ? t('idePanels.preview.portrait') : t('idePanels.preview.landscape')}
                />
                <IconButton
                  icon={showDeviceFrameInPreview ? 'i-ph:device-mobile' : 'i-ph:device-mobile-slash'}
                  onClick={() => setShowDeviceFrameInPreview(!showDeviceFrameInPreview)}
                  title={showDeviceFrameInPreview ? t('idePanels.preview.hideFrame') : t('idePanels.preview.showFrame')}
                />
              </>
            )}
            <IconButton
              icon="i-ph:cursor-click"
              onClick={toggleInspectorMode}
              className={
                isInspectorMode ? 'bg-bolt-elements-background-depth-3 !text-bolt-elements-item-contentAccent' : ''
              }
              title={isInspectorMode ? t('idePanels.preview.disableInspect') : t('idePanels.preview.enableInspect')}
            />
            <button
              type="button"
              className="bolt-preview-toolbar-button"
              aria-pressed={devToolsOpen}
              onClick={() => {
                setDevToolsOpen((open) => !open);
                setActiveDevToolsTab('console');
              }}
              title={t('idePanels.preview.openDevTools')}
              aria-label={t('idePanels.preview.openDevTools')}
              data-vc-tooltip={t('idePanels.preview.openDevTools')}
            >
              <span className="i-ph:wrench" aria-hidden />
              <span>{t('idePanels.preview.devTools')}</span>
            </button>
            <button
              type="button"
              className="bolt-preview-toolbar-button"
              disabled={!selectedPreviewElement}
              onClick={openSelectedElementSource}
              title={inspectToCodeHint}
              aria-label={inspectToCodeHint}
              data-vc-tooltip={inspectToCodeHint}
            >
              <span className="i-ph:code" aria-hidden />
              <span>{t('idePanels.preview.inspectToCode')}</span>
            </button>
            <IconButton
              icon={isFullscreen ? 'i-ph:arrows-in' : 'i-ph:arrows-out'}
              onClick={toggleFullscreen}
              title={isFullscreen ? t('idePanels.preview.exitFullscreen') : t('idePanels.preview.fullscreen')}
            />
            <button
              type="button"
              className="bolt-preview-toolbar-button bolt-preview-open-external"
              onClick={openInNewTab}
              disabled={!activePreview}
              title={t('idePanels.preview.openBrowser')}
              aria-label={t('idePanels.preview.openBrowser')}
              data-vc-tooltip={t('idePanels.preview.openBrowser')}
            >
              <span className="i-ph:arrow-square-out" aria-hidden />
              <span>{t('idePanels.preview.open')}</span>
            </button>
            <IconButton
              ref={logsButtonRef}
              icon="i-ph:terminal-window"
              onClick={() => {
                logsOpenerRef.current = logsButtonRef.current;
                setActiveLogTab('webview');
                setLogsOpen((open) => !open);
              }}
              title={t('idePanels.preview.webviewLogs')}
            />

            <div ref={windowMenuRef} className="flex items-center relative">
              <IconButton
                ref={windowMenuTriggerRef}
                icon="i-ph:browser"
                ariaExpanded={isWindowSizeDropdownOpen}
                onClick={(event) => {
                  if (!isWindowSizeDropdownOpen) {
                    event.currentTarget.focus();
                  }

                  setIsWindowSizeDropdownOpen(!isWindowSizeDropdownOpen);
                }}
                title={t('idePanels.preview.windowOptions')}
              />

              {isWindowSizeDropdownOpen && (
                <>
                  <div
                    className="fixed inset-0 z-50"
                    aria-hidden="true"
                    onClick={() => setIsWindowSizeDropdownOpen(false)}
                  />
                  <div className="bolt-preview-window-menu">
                    <div className="bolt-preview-window-menu-header">
                      <div>
                        <strong>{t('idePanels.preview.window')}</strong>
                        <span>{t('idePanels.preview.windowBody')}</span>
                      </div>
                      <span className="i-ph:browser" aria-hidden />
                    </div>
                    <div className="bolt-preview-window-menu-actions">
                      <button onClick={openInNewTab}>
                        <span className="i-ph:arrow-square-out" aria-hidden />
                        <strong>{t('idePanels.preview.newTab')}</strong>
                      </button>
                      <button
                        onClick={() => {
                          if (!activePreview?.baseUrl) {
                            console.warn('[Preview] No active preview available');
                            return;
                          }

                          const previewTarget = previewWindowTarget(activePreview.baseUrl);

                          window.open(
                            previewTarget.url,
                            `preview-${previewTarget.id}`,
                            'width=1280,height=720,menubar=no,toolbar=no,location=no,status=no,resizable=yes',
                          );
                        }}
                      >
                        <span className="i-ph:browser" aria-hidden />
                        <strong>{t('idePanels.preview.windowShort')}</strong>
                      </button>
                    </div>
                    <div className="bolt-preview-window-menu-section">
                      <button
                        type="button"
                        className="bolt-preview-window-menu-toggle"
                        aria-pressed={showDeviceFrame}
                        onClick={() => setShowDeviceFrame(!showDeviceFrame)}
                      >
                        <span>{t('idePanels.preview.showDeviceFrame')}</span>
                        <span className="bolt-preview-window-switch" aria-hidden>
                          <span />
                        </span>
                      </button>
                      <button
                        type="button"
                        className="bolt-preview-window-menu-toggle"
                        aria-pressed={isLandscape}
                        onClick={() => setIsLandscape(!isLandscape)}
                      >
                        <span>{t('idePanels.preview.landscapeMode')}</span>
                        <span className="bolt-preview-window-switch" aria-hidden>
                          <span />
                        </span>
                      </button>
                    </div>
                    <div className="bolt-preview-window-menu-label">{t('idePanels.preview.responsivePresets')}</div>
                    <div className="bolt-preview-window-menu-sizes">
                      {windowSizes.map((size) => (
                        <button
                          key={size.name}
                          className="bolt-preview-window-size"
                          onClick={() => {
                            setSelectedWindowSize(size);
                            setIsWindowSizeDropdownOpen(false);
                            openInNewWindow(size);
                          }}
                        >
                          <span className={size.icon} aria-hidden />
                          <div>
                            <strong>{size.name}</strong>
                            <small>
                              {isLandscape && (size.frameType === 'mobile' || size.frameType === 'tablet')
                                ? `${size.height} × ${size.width}`
                                : `${size.width} × ${size.height}`}
                              {size.hasFrame && showDeviceFrame ? ` (${t('idePanels.preview.withFrame')})` : ''}
                            </small>
                          </div>
                          {selectedWindowSize.name === size.name && <span className="i-ph:check" aria-hidden />}
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>

        {(projectId || hasAppliedChanges) && activePreview && !showPreviewWarning ? (
          <p data-testid="preview-version-note" className="shrink-0 px-3 py-1 text-xs text-bolt-elements-textSecondary">
            {t('idePanels.preview.checkVersion')}
          </p>
        ) : null}
        {showPreviewWarning ? (
          <div
            role="alert"
            className="shrink-0 border-t border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 p-3 text-sm"
          >
            <p className="font-medium">{t('idePanels.preview.reportedErrorTitle')}</p>
            <p className="mt-1 text-bolt-elements-textSecondary">
              {lastContentAt.current ? (
                <>
                  {t('idePanels.preview.previousContent')}{' '}
                  <time dateTime={lastContentAt.current.toISOString()}>
                    {lastContentAt.current.toLocaleString(activeLanguage)}
                  </time>
                </>
              ) : (
                t('idePanels.preview.unconfirmedContent')
              )}
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              <button
                type="button"
                className="min-h-[44px] rounded border border-bolt-elements-borderColor px-3"
                disabled={failedRunWithFrame && isStartingPreview}
                onClick={failedRunWithFrame ? relancerLeDemarrage : () => reloadPreview()}
              >
                {t(failedRunWithFrame ? 'idePanels.preview.runPreview' : 'idePanels.preview.refresh')}
              </button>
              <button
                type="button"
                className="min-h-[44px] rounded border border-bolt-elements-borderColor px-3"
                onClick={openPreviewLogs}
              >
                {t('idePanels.preview.viewLogs')}
              </button>
              {reportedPreviewError?.source ? (
                <button
                  type="button"
                  className="min-h-11 rounded border border-bolt-elements-borderColor px-3"
                  onClick={() => {
                    const source = reportedPreviewError.source;

                    if (source) {
                      openPreviewSource(source.path, source.line);
                    }
                  }}
                >
                  {t('idePanels.preview.openAffectedFile')}
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

        <div
          className="bolt-project-webview-frame flex-1 border-t border-bolt-elements-borderColor flex justify-center items-center overflow-auto"
          data-preview-device={previewDevice}
        >
          <div
            className="bolt-project-webview-viewport"
            style={{
              width: previewViewportWidth,
              height: '100%',
              overflow: 'auto',
              background: 'var(--bolt-elements-background-depth-1)',
              position: 'relative',
              display: 'flex',
              justifyContent: 'center',
              alignItems: 'center',
            }}
          >
            {!previewFrameSuppressed && !upstreamFailed && (activePreview || staticPreviewHtml) ? (
              <>
                {/*
                 * Each frame mode has its own key: recycling a loaded srcdoc frame as
                 * the boot placeholder adds iframe history entries that consume browser Back.
                 * Static-preview iframe sandbox deliberately omits allow-same-origin:
                 * srcDoc loads project-controlled HTML first-party, so granting it the
                 * IDE's own origin would expose our cookies/localStorage/IndexedDB and
                 * same-origin APIs (stored XSS / session theft). Without it the iframe
                 * runs at an opaque (null) origin — scripts still work, fully isolated.
                 */}
                {staticPreviewHtml && !activePreview ? <LocalPreviewFrame /> : null}
                {staticPreviewHtml && !activePreview ? (
                  <iframe
                    key={staticDocumentKey}
                    ref={iframeRef}
                    title={t('idePanels.preview.iframeTitle')}
                    className="border-none w-full h-full bg-white"
                    srcDoc={staticPreviewHtml}
                    sandbox="allow-scripts allow-forms allow-modals"
                    allow="cross-origin-isolated"
                    onLoad={() => recordPreviewLoad('static-preview')}
                    data-testid="preview-iframe"
                  />
                ) : isDeviceModeOn && showDeviceFrameInPreview ? (
                  <div
                    className="device-wrapper"
                    style={{
                      display: 'flex',
                      justifyContent: 'center',
                      alignItems: 'center',
                      width: '100%',
                      height: '100%',
                      padding: '0',
                      overflow: 'auto',
                      transition: 'all 0.3s ease',
                      position: 'relative',
                    }}
                  >
                    <div
                      className="device-frame-container"
                      style={{
                        position: 'relative',
                        borderRadius: selectedWindowSize.frameType === 'mobile' ? '36px' : '20px',
                        background: 'var(--vc-ide-bg-hover)',
                        padding: getFramePadding(),
                        boxShadow: 'var(--vc-ui-shadow-xl)',
                        overflow: 'hidden',
                        transform: 'scale(1)',
                        transformOrigin: 'center center',
                        transition: 'all 0.3s ease',
                        margin: '40px',
                        width: isLandscape
                          ? `${selectedWindowSize.height + (selectedWindowSize.frameType === 'mobile' ? 120 : 60)}px`
                          : `${selectedWindowSize.width + (selectedWindowSize.frameType === 'mobile' ? 40 : 60)}px`,
                        height: isLandscape
                          ? `${selectedWindowSize.width + (selectedWindowSize.frameType === 'mobile' ? 80 : 60)}px`
                          : `${selectedWindowSize.height + (selectedWindowSize.frameType === 'mobile' ? 80 : 100)}px`,
                      }}
                    >
                      {/* Notch - positioned based on orientation */}
                      <div
                        style={{
                          position: 'absolute',
                          top: isLandscape ? '50%' : '20px',
                          left: isLandscape ? '30px' : '50%',
                          transform: isLandscape ? 'translateY(-50%)' : 'translateX(-50%)',
                          width: isLandscape ? '8px' : selectedWindowSize.frameType === 'mobile' ? '60px' : '80px',
                          height: isLandscape ? (selectedWindowSize.frameType === 'mobile' ? '60px' : '80px') : '8px',
                          background: 'var(--vc-ide-bg-app)',
                          borderRadius: '4px',
                          zIndex: 2,
                        }}
                      />

                      {/* Home button - positioned based on orientation */}
                      <div
                        style={{
                          position: 'absolute',
                          bottom: isLandscape ? '50%' : '15px',
                          right: isLandscape ? '30px' : '50%',
                          transform: isLandscape ? 'translateY(50%)' : 'translateX(50%)',
                          width: isLandscape ? '4px' : '40px',
                          height: isLandscape ? '40px' : '4px',
                          background: 'var(--vc-ide-bg-app)',
                          borderRadius: '50%',
                          zIndex: 2,
                        }}
                      />

                      <iframe
                        key={`device-runtime-preview:${runtimeFrameKey}`}
                        ref={iframeRef}
                        title={t('idePanels.preview.iframeTitle')}
                        style={{
                          border: 'none',
                          width: isLandscape ? `${selectedWindowSize.height}px` : `${selectedWindowSize.width}px`,
                          height: isLandscape ? `${selectedWindowSize.width}px` : `${selectedWindowSize.height}px`,
                          background: 'white',
                          display: 'block',
                        }}
                        src={iframeUrl}
                        sandbox="allow-scripts allow-forms allow-popups allow-modals allow-storage-access-by-user-activation allow-same-origin"
                        allow="cross-origin-isolated"
                        onFocus={protectFocusedFrame}
                        onLoad={() => recordPreviewLoad(iframeUrl)}
                        onError={handlePreviewFrameError}
                        data-testid="preview-iframe"
                      />
                    </div>
                  </div>
                ) : (
                  <iframe
                    key={`runtime-preview:${runtimeFrameKey}`}
                    ref={iframeRef}
                    title={t('idePanels.preview.iframeTitle')}
                    className="border-none w-full h-full bg-bolt-elements-background-depth-1"
                    src={iframeUrl}
                    sandbox="allow-scripts allow-forms allow-popups allow-modals allow-storage-access-by-user-activation allow-same-origin"
                    allow="geolocation; ch-ua-full-version-list; cross-origin-isolated; screen-wake-lock; publickey-credentials-get; shared-storage-select-url; ch-ua-arch; bluetooth; compute-pressure; ch-prefers-reduced-transparency; deferred-fetch; usb; ch-save-data; publickey-credentials-create; shared-storage; deferred-fetch-minimal; run-ad-auction; ch-ua-form-factors; ch-downlink; otp-credentials; payment; ch-ua; ch-ua-model; ch-ect; autoplay; camera; private-state-token-issuance; accelerometer; ch-ua-platform-version; idle-detection; private-aggregation; interest-cohort; ch-viewport-height; local-fonts; ch-ua-platform; midi; ch-ua-full-version; xr-spatial-tracking; clipboard-read; gamepad; display-capture; keyboard-map; join-ad-interest-group; ch-width; ch-prefers-reduced-motion; browsing-topics; encrypted-media; gyroscope; serial; ch-rtt; ch-ua-mobile; window-management; unload; ch-dpr; ch-prefers-color-scheme; ch-ua-wow64; attribution-reporting; fullscreen; identity-credentials-get; private-state-token-redemption; hid; ch-ua-bitness; storage-access; sync-xhr; ch-device-memory; ch-viewport-width; picture-in-picture; magnetometer; clipboard-write; microphone"
                    onFocus={protectFocusedFrame}
                    onLoad={() => recordPreviewLoad(iframeUrl)}
                    onError={handlePreviewFrameError}
                    data-testid="preview-iframe"
                  />
                )}
                {previewLoadingOverlayMode === 'resume' ? (
                  <PreviewResumeSkeleton
                    currentTask={
                      activePreview?.ready === false
                        ? t('idePanels.preview.reconnecting')
                        : t('idePanels.preview.reattaching')
                    }
                  />
                ) : previewLoadingOverlayMode === 'rebuild' ? (
                  <PreviewLoadingOverlay
                    activeStep={previewBootProgress.activeStep}
                    startupNotice={startupNotice}
                    currentTask={
                      previewStatus ??
                      (activePreview?.ready === false
                        ? t('idePanels.preview.waitingPort')
                        : t('idePanels.preview.loadingWebview'))
                    }
                    logs={recentPreviewLogs}
                    progress={
                      previewBootProgress.progress === null
                        ? null
                        : Math.min(previewBootProgress.progress, activePreview?.ready === false ? 84 : 92)
                    }
                    steps={previewBootSteps}
                    onViewLogs={openPreviewLogs}
                  />
                ) : null}
                <Inspector
                  isActive={isInspectorMode}
                  iframeRef={iframeRef}
                  onElementSelect={handleInspectorElementSelect}
                />
                <ScreenshotSelector
                  isSelectionMode={isSelectionMode}
                  setIsSelectionMode={setIsSelectionMode}
                  containerRef={iframeRef}
                />
              </>
            ) : (
              <>
                {upstreamFailed ||
                previewStoppedByUser ||
                previewServerState.status === 'error' ||
                previewRunFailed ||
                workspaceError ? (
                  <PreviewNotRunningState
                    onViewLogs={openPreviewLogs}
                    detail={
                      upstreamFailed && activePreview
                        ? t('idePanels.preview.upstreamUnavailable', { port: activePreview.port })
                        : previewServerState.status === 'error'
                          ? previewServerState.error
                          : previewServerState.status === 'stopping'
                            ? t('idePanels.preview.stopping')
                            : previewStoppedByUser
                              ? t('idePanels.preview.userStopped')
                              : (previewStatus ?? (workspaceError ? t('idePanels.preview.workspaceFailed') : undefined))
                    }
                    isRunning={previewServerState.status === 'stopping' || (!previewStoppedByUser && isStartingPreview)}
                    runLabel={
                      previewServerState.status === 'stopping'
                        ? compactPreviewRunText('stopping', activeLanguage)
                        : undefined
                    }
                    logs={workspaceLogs.slice(-8)}
                    onRun={relancerLeDemarrage}
                    onReinstall={() => void startPreviewServer('install')}
                  />
                ) : (
                  <>
                    {shouldShowPreviewStartupOverlay ? (
                      <iframe
                        key="boot-preview"
                        title={t('idePanels.preview.iframeTitle')}
                        data-testid="preview-iframe"
                        className="bolt-preview-iframe bolt-preview-iframe--booting"
                        src="about:blank"
                      />
                    ) : null}
                    {!shouldShowPreviewStartupOverlay ? (
                      <PreviewSplashSequence
                        appName={projectId ? t('idePanels.preview.projectPreview') : undefined}
                        activeStep={previewBootProgress.activeStep}
                        startupNotice={startupNotice}
                        currentTask={
                          previewStatus ??
                          (workspaceReady
                            ? t('idePanels.preview.startingServer')
                            : t('idePanels.preview.startingWorkspace'))
                        }
                        isBusy={isStartingPreview || isRefreshingPorts || autoStart || !workspaceReady}
                        progress={previewBootProgress.progress}
                        logs={recentPreviewLogs}
                        steps={previewBootSteps}
                        onViewLogs={openPreviewLogs}
                        bloque={demarrageEstBloque || startOverdue}
                        startPending={startPending}
                        onRelancer={startPending ? undefined : relancerLeDemarrage}
                      />
                    ) : null}
                    {shouldShowPreviewStartupOverlay ? (
                      <PreviewLoadingOverlay
                        activeStep={previewBootProgress.activeStep}
                        startupNotice={startupNotice}
                        currentTask={
                          previewStatus ??
                          (workspaceReady
                            ? t('idePanels.preview.startingServer')
                            : t('idePanels.preview.startingWorkspace'))
                        }
                        logs={recentPreviewLogs}
                        progress={
                          previewBootProgress.progress === null ? null : Math.min(previewBootProgress.progress, 84)
                        }
                        steps={previewBootSteps}
                        onViewLogs={openPreviewLogs}
                        bloque={demarrageEstBloque || startOverdue}
                        startPending={startPending}
                        onRelancer={startPending ? undefined : relancerLeDemarrage}
                      />
                    ) : null}
                  </>
                )}
              </>
            )}

            {isDeviceModeOn && !showDeviceFrameInPreview && (
              <>
                {/* Width indicator */}
                <div
                  style={{
                    position: 'absolute',
                    top: '-25px',
                    left: '50%',
                    transform: 'translateX(-50%)',
                    background: 'var(--bolt-elements-background-depth-3, var(--vc-ide-bg-card))',
                    color: 'var(--bolt-elements-textPrimary, white)',
                    padding: '2px 8px',
                    borderRadius: '4px',
                    fontSize: '12px',
                    pointerEvents: 'none',
                    opacity: isResizing ? 1 : 0,
                    transition: 'opacity 0.3s',
                  }}
                >
                  {currentWidth} {t('idePanels.preview.pixelUnit')}
                </div>

                <ResizeHandle side="left" />
                <ResizeHandle side="right" />
              </>
            )}
          </div>
        </div>
        {logsOpen && (
          <section className="bolt-preview-logs-panel" aria-label={t('idePanels.preview.logsLabel')}>
            <header>
              <div role="tablist" aria-label={t('idePanels.preview.logType')}>
                {(['webview', 'server'] as const).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    role="tab"
                    aria-selected={activeLogTab === tab}
                    onClick={() => setActiveLogTab(tab)}
                  >
                    {tab === 'webview' ? t('idePanels.preview.webviewLogs') : t('idePanels.preview.serverLogs')}
                  </button>
                ))}
              </div>
              <button
                type="button"
                aria-label={t('idePanels.preview.openLogsRight')}
                onClick={() => {
                  setLogsOpen(false);
                  onOpenLogsRight?.();
                }}
              >
                <span className="i-ph:sidebar-simple" aria-hidden />
                {t('idePanels.preview.dockRight')}
              </button>
              {/*
               * FERMER, partout. Sur téléphone « Ancrer à droite » est caché (pas de
               * volet de droite) et il ne restait AUCUN moyen de refermer les
               * journaux — Avi, 07/09 08:19 : « quand j'ouvre les journaux je ne
               * peux pas les fermer ». Une croix, visible sur tous les formats.
               */}
              <button
                type="button"
                className="bolt-preview-logs-close"
                aria-label={t('idePanels.preview.hideLogs')}
                title={t('idePanels.preview.hideLogs')}
                onClick={() => {
                  setLogsOpen(false);

                  const target = [logsOpenerRef.current, logsButtonRef.current].find(
                    (button) =>
                      button?.isConnected &&
                      !button.disabled &&
                      button.getClientRects().length > 0 &&
                      getComputedStyle(button).visibility === 'visible',
                  );
                  target?.focus({ preventScroll: true });
                }}
              >
                <span className="i-ph:x" aria-hidden />
              </button>
            </header>
            <pre style={reportedPreviewError ? { color: 'var(--bolt-elements-textPrimary)' } : undefined}>
              {(activeLogTab === 'webview'
                ? [
                    t('idePanels.preview.logUrl', {
                      url: iframeUrl ?? t('idePanels.preview.notRunning'),
                    }),
                    t('idePanels.preview.logPort', {
                      port: activePreview?.port ?? t('idePanels.preview.none'),
                    }),
                    t('idePanels.preview.logDevice', { device: previewDeviceLabel(previewDevice, t) }),
                    t('idePanels.preview.logStatus', {
                      status: previewStatus ?? t('idePanels.preview.ready'),
                    }),
                  ]
                : workspaceLogs.length
                  ? // L'agent journalise en JSON : on montre ce qu'un humain lit (capture iPhone 06/09 10:35).
                    workspaceLogs.slice(-120).map((ligne) => texteRuntimeLisible(String(ligne)))
                  : [t('idePanels.preview.noServerLogs')]
              ).join('\n')}
            </pre>
          </section>
        )}
        {devToolsOpen && (
          <section className="bolt-preview-devtools-panel" aria-label={t('idePanels.preview.devToolsLabel')}>
            <header>
              <div role="tablist" aria-label={t('idePanels.preview.devToolsTabs')}>
                {(['console', 'network', 'elements'] as const).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    role="tab"
                    aria-selected={activeDevToolsTab === tab}
                    onClick={() => setActiveDevToolsTab(tab)}
                  >
                    {tab === 'console'
                      ? t('idePanels.preview.console')
                      : tab === 'network'
                        ? t('idePanels.preview.network')
                        : t('idePanels.preview.elements')}
                  </button>
                ))}
              </div>
              <div>
                <button
                  type="button"
                  onClick={() => {
                    /*
                     * Clear the ACTIVE tab's data. Previously this only cleared
                     * the console list, so on the Network/Elements tabs the
                     * button did nothing.
                     */
                    if (activeDevToolsTab === 'network') {
                      setPreviewNetworkEvents([]);
                    } else if (activeDevToolsTab === 'elements') {
                      setSelectedPreviewElement(null);
                    } else {
                      setPreviewConsoleEvents([]);
                    }
                  }}
                >
                  {t('idePanels.common.clear')}
                </button>
                <button
                  type="button"
                  aria-label={t('idePanels.preview.closeDevTools')}
                  onClick={() => setDevToolsOpen(false)}
                >
                  <span className="i-ph:x" aria-hidden />
                </button>
              </div>
            </header>
            {activeDevToolsTab === 'console' && (
              <div className="bolt-preview-devtools-body" role="log" aria-live="polite">
                {previewConsoleEvents.length ? (
                  previewConsoleEvents.map((event, index) => {
                    const source = event.source;

                    return (
                      <div key={`${event.level}-${index}`} data-level={event.level}>
                        <strong>{previewConsoleLevel(event.level, t)}</strong>
                        <span>{renderConsoleMessage(event.message, t)}</span>
                        {source ? (
                          <button
                            type="button"
                            className="bolt-preview-console-open"
                            onClick={() => openPreviewSource(source.path, source.line)}
                            title={t('idePanels.preview.openLocation', {
                              location: `${source.path}:${source.line}`,
                            })}
                            aria-label={t('idePanels.preview.openFileLine', {
                              path: source.path,
                              line: source.line,
                            })}
                          >
                            <span className="i-ph:arrow-square-out" aria-hidden />
                            {source.path.split('/').pop()}:{source.line}
                          </button>
                        ) : null}
                      </div>
                    );
                  })
                ) : (
                  <EmptyState
                    variant="compact"
                    icon="i-ph:check-circle"
                    title={t('idePanels.preview.noConsoleErrors')}
                    description={t('idePanels.preview.consoleEmptyBody')}
                  />
                )}
              </div>
            )}
            {activeDevToolsTab === 'network' && (
              <div className="bolt-preview-devtools-body">
                {previewNetworkEvents.length ? (
                  previewNetworkEvents.map((event, index) => (
                    <div key={`${event.url}-${index}`} data-level={event.status === 'ready' ? 'info' : 'trace'}>
                      <strong>{event.method}</strong>
                      <span title={event.url}>{event.url}</span>
                      <em>{previewNetworkStatus(event.status, t)}</em>
                      <small>{previewNetworkSource(event.source, t)}</small>
                    </div>
                  ))
                ) : (
                  <EmptyState
                    variant="compact"
                    icon="i-ph:globe-simple"
                    title={t('idePanels.preview.noNavigations')}
                    description={t('idePanels.preview.noNavigationsBody')}
                  />
                )}
              </div>
            )}
            {activeDevToolsTab === 'elements' && (
              <div className="bolt-preview-devtools-body">
                {selectedPreviewElement ? (
                  <>
                    <div data-level="info">
                      <strong>{selectedPreviewElement.tagName.toLowerCase()}</strong>
                      <span>
                        {selectedPreviewElement.id ? `#${selectedPreviewElement.id}` : ''}
                        {selectedPreviewElement.className
                          ? `.${selectedPreviewElement.className.split(/\s+/).filter(Boolean).join('.')}`
                          : ''}
                      </span>
                    </div>
                    <div data-level="trace">
                      <strong>{t('idePanels.preview.text')}</strong>
                      <span>{selectedPreviewElement.textContent?.trim() || t('idePanels.preview.noText')}</span>
                    </div>
                    {selectedPreviewElement.source?.fileName ? (
                      <div data-level="info">
                        <strong>{t('idePanels.preview.source')}</strong>
                        <span>
                          {selectedPreviewElement.source.fileName.split('/').pop()}:
                          {selectedPreviewElement.source.lineNumber ?? '?'}
                        </span>
                      </div>
                    ) : null}
                    <button type="button" className="bolt-preview-devtools-primary" onClick={openSelectedElementSource}>
                      {selectedPreviewElement.source?.fileName
                        ? t('idePanels.preview.openSource', {
                            location: `${selectedPreviewElement.source.fileName.split('/').pop()}:${selectedPreviewElement.source.lineNumber ?? '?'}`,
                          })
                        : t('idePanels.preview.openMatchingSource')}
                    </button>
                  </>
                ) : (
                  <EmptyState
                    variant="compact"
                    icon="i-ph:cursor-click"
                    title={t('idePanels.preview.noElement')}
                    description={t('idePanels.preview.noElementBody')}
                  />
                )}
              </div>
            )}
          </section>
        )}
      </div>
    );
  },
);

function previewDeviceLabel(device: PreviewDevice, t: Translate): string {
  const keyByDevice: Record<PreviewDevice, string> = {
    desktop: 'idePanels.preview.desktop',
    tablet: 'idePanels.preview.tablet',
    mobile: 'idePanels.preview.mobile',
    custom: 'idePanels.preview.customWidth',
  };

  return t(keyByDevice[device]);
}

function previewConsoleLevel(level: string, t: Translate): string {
  const keyByLevel: Record<string, string> = {
    error: 'idePanels.preview.levelError',
    warn: 'idePanels.preview.levelWarning',
    warning: 'idePanels.preview.levelWarning',
    info: 'idePanels.preview.levelInfo',
    log: 'idePanels.preview.levelLog',
  };

  return t(keyByLevel[level.toLowerCase()] ?? 'idePanels.common.unavailable');
}

function previewNetworkStatus(status: string, t: Translate): string {
  const keyByStatus: Record<string, string> = {
    detecting: 'idePanels.preview.networkDetecting',
    ready: 'idePanels.preview.networkReady',
    reloaded: 'idePanels.preview.networkReloaded',
    'upstream-not-ready': 'idePanels.preview.networkWaiting',
    loaded: 'idePanels.preview.networkLoaded',
    navigated: 'idePanels.preview.networkNavigated',
  };

  return t(keyByStatus[status] ?? 'idePanels.preview.networkUnavailable');
}

function previewNetworkSource(source: string, t: Translate): string {
  if (source.startsWith('port:')) {
    return t('idePanels.preview.sourcePort', { port: source.slice('port:'.length) });
  }

  if (source === 'address-bar') {
    return t('idePanels.preview.sourceAddress');
  }

  if (source === 'iframe') {
    return t('idePanels.preview.sourceIframe');
  }

  return t('idePanels.preview.sourceSystem');
}

/*
 * Live `prefers-reduced-motion: reduce` state. Users who ask for reduced motion
 * should not get auto-advancing carousels; returns false during SSR / when
 * matchMedia is unavailable so the default (animated) behaviour is unchanged.
 */
function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(
    () =>
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return undefined;
    }

    const mql = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (event: MediaQueryListEvent) => setReduced(event.matches);
    setReduced(mql.matches);
    mql.addEventListener('change', onChange);

    return () => mql.removeEventListener('change', onChange);
  }, []);

  return reduced;
}

export function PreviewSplashSequence({
  appName,
  activeStep,
  bloque,
  startPending,
  currentTask,
  startupNotice,
  isBusy,
  logs,
  onRelancer,
  onViewLogs,
  progress,
  steps,
}: {
  appName?: string;
  activeStep: PreviewBootStepId;
  bloque?: boolean;
  startPending?: boolean;
  currentTask: string;
  startupNotice?: string;
  isBusy: boolean;
  logs?: string[];
  onRelancer?: () => void;
  onViewLogs?: MouseEventHandler<HTMLButtonElement>;
  progress: number | null;
  steps: Array<{ id: PreviewBootStepId; label: string; description: string }>;
}) {
  const { t } = useTranslation();
  const task = progress === null ? startupNotice : currentTask;
  const [activeSlide, setActiveSlide] = useState(0);
  const [paused, setPaused] = useState(false);
  const reducedMotion = useReducedMotion();
  const previewSplashSlides = useMemo(() => getPreviewSplashSlides(t), [t]);

  useEffect(() => {
    // Freeze the carousel for reduced-motion users and while hovered/focused.
    if (reducedMotion || paused) {
      return undefined;
    }

    const interval = window.setInterval(() => {
      setActiveSlide((slide) => (slide + 1) % previewSplashSlides.length);
    }, 3600);

    return () => window.clearInterval(interval);
  }, [reducedMotion, paused]);

  const slide = previewSplashSlides[activeSlide];

  return (
    <div
      className="bolt-preview-splash"
      data-testid="preview-splash-sequence"
      role="status"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocusCapture={() => setPaused(true)}
      onBlurCapture={() => setPaused(false)}
    >
      <div className="bolt-preview-splash-shell">
        <div className="bolt-preview-splash-chrome">
          <span />
          <span />
          <span />
          <div />
        </div>
        {/* Decorative marketing carousel — hidden from assistive tech so its
            auto-rotation doesn't spam a screen reader every few seconds. The
            meaningful boot step/task below stays announced via role="status". */}
        <div key={slide.headline} className="bolt-preview-splash-slide" aria-hidden>
          <PreviewSplashSlide slide={slide} />
        </div>
        <div className="bolt-preview-splash-task" data-vc-demarrage={bloque ? 'bloque' : undefined}>
          {/*
            BUG-IDE-006 — le rouet s'efface dès que plus rien n'avance : un
            rouet qui tourne AFFIRME une progression. C'est ce qui rendait un
            démarrage impossible indiscernable d'un démarrage lent.
          */}
          {bloque ? <span className="i-ph:warning-circle" aria-hidden /> : null}
          {isBusy && !bloque ? <span className="i-ph:circle-notch animate-spin" aria-hidden /> : null}
          <span>
            <strong>
              {bloque
                ? t('idePanels.preview.stalledTitle')
                : progress === null
                  ? `${t('idePanels.preview.preparing')}…`
                  : (steps.find((step) => step.id === activeStep)?.label ?? t('idePanels.preview.preparing'))}
            </strong>
            {bloque || task ? (
              <small>
                {bloque ? t(startPending ? 'idePanels.preview.startPending' : 'idePanels.preview.stalledBody') : task}
              </small>
            ) : null}
          </span>
          {onViewLogs ? (
            <button type="button" onClick={onViewLogs}>
              {t('idePanels.preview.viewLogs')}
            </button>
          ) : null}
          {bloque && onRelancer ? (
            <button type="button" data-testid="preview-splash-demarrage-relancer" onClick={onRelancer}>
              {t('idePanels.preview.stalledRestart')}
            </button>
          ) : null}
        </div>
        {progress !== null ? (
          <>
            <div
              className="bolt-preview-splash-progress"
              role="progressbar"
              aria-label={t('idePanels.preview.startupProgress')}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(progress)}
            >
              <span style={{ backgroundColor: slide.color, width: `${Math.max(8, Math.min(progress, 100))}%` }} />
            </div>
            <div className="bolt-preview-splash-steps" aria-label={t('idePanels.preview.startupSteps')}>
              {steps.map((step) => {
                const stepIndex = steps.findIndex((item) => item.id === step.id);
                const activeIndex = steps.findIndex((item) => item.id === activeStep);
                const state = stepIndex === activeIndex ? 'active' : 'pending';

                return (
                  <div key={step.id} data-state={state} title={step.description}>
                    <span aria-hidden>{stepIndex + 1}</span>
                    <strong>{step.label}</strong>
                  </div>
                );
              })}
            </div>
          </>
        ) : null}
        <div className="bolt-preview-splash-footer">
          <div className="bolt-preview-splash-dots" aria-label={t('idePanels.preview.preparationSlides')}>
            {previewSplashSlides.map((item, index) => (
              <button
                key={item.headline}
                type="button"
                className={index === activeSlide ? 'active' : undefined}
                onClick={() => setActiveSlide(index)}
                aria-label={t('idePanels.preview.showSlide', { headline: item.headline })}
              />
            ))}
          </div>
          {appName ? <p>{t('idePanels.preview.preparingApp', { app: appName })}</p> : null}
        </div>
        {logs?.length ? <pre className="bolt-preview-splash-log">{journalLisible(logs)}</pre> : null}
      </div>
    </div>
  );
}

/*
 * Lightweight resume skeleton shown while re-adopting an already-running
 * workspace on reopen. Deliberately NOT the install/boot progress overlay — the
 * pod is up and serving, so the user is only reconnecting, not rebuilding from
 * scratch. Uses E-Code IDE tokens (accent-action) so it matches the shell.
 */
function PreviewResumeSkeleton({ currentTask }: { currentTask: string }) {
  const { t } = useTranslation();

  return (
    <div className="bolt-preview-resume-overlay" data-testid="preview-resume-skeleton" role="status" aria-live="polite">
      <div className="bolt-preview-resume-card">
        <span className="bolt-preview-resume-spinner i-ph:circle-notch animate-spin" aria-hidden />
        <div className="bolt-preview-resume-copy">
          <span>{t('idePanels.preview.resuming')}</span>
          <h3>{t('idePanels.preview.reattachingTitle')}</h3>
          <p>{currentTask}</p>
        </div>
        <div className="bolt-preview-resume-skeleton-lines" aria-hidden>
          <span />
          <span />
          <span />
        </div>
      </div>
    </div>
  );
}

export function PreviewLoadingOverlay({
  activeStep,
  bloque,
  startPending,
  currentTask,
  startupNotice,
  logs,
  onRelancer,
  onViewLogs,
  progress,
  steps,
}: {
  activeStep: PreviewBootStepId;
  bloque?: boolean;
  startPending?: boolean;
  currentTask: string;
  startupNotice?: string;
  logs: string[];
  onRelancer?: () => void;
  onViewLogs?: MouseEventHandler<HTMLButtonElement>;
  progress: number | null;
  steps: Array<{ id: PreviewBootStepId; label: string; description: string }>;
}) {
  const { t } = useTranslation();
  const task = progress === null ? startupNotice : currentTask;

  const activeLabel =
    progress === null
      ? `${t('idePanels.preview.preparing')}…`
      : (steps.find((step) => step.id === activeStep)?.label ?? t('idePanels.preview.preparing'));

  return (
    <div
      className="bolt-preview-loading-overlay"
      data-testid="preview-loading-overlay"
      role="status"
      aria-live="polite"
    >
      <div className="bolt-preview-loading-card" data-vc-demarrage={bloque ? 'bloque' : undefined}>
        {/*
          BUG-IDE-006 — le rouet DISPARAÎT quand plus rien n'avance. Le laisser
          tourner sous un message « ça ne progresse plus » remettrait les deux
          affirmations contradictoires que ce point corrige.
        */}
        {bloque ? (
          <span className="bolt-preview-loading-spinner i-ph:warning-circle" aria-hidden />
        ) : (
          <span className="bolt-preview-loading-spinner i-ph:circle-notch animate-spin" aria-hidden />
        )}
        <div className="bolt-preview-loading-copy">
          <span>{t('idePanels.preview.webviewStartup')}</span>
          <h3 data-testid="preview-loading-current-step">{activeLabel}</h3>
          {task ? <p>{task}</p> : null}
        </div>
        {progress !== null ? (
          <>
            <div
              className="bolt-preview-loading-progress"
              role="progressbar"
              aria-label={t('idePanels.preview.webviewProgress')}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(progress)}
            >
              <span style={{ width: `${Math.max(8, Math.min(progress, 100))}%` }} />
            </div>
            <ol className="bolt-preview-loading-steps" aria-label={t('idePanels.preview.webviewSteps')}>
              {steps.map((step) => {
                const stepIndex = steps.findIndex((item) => item.id === step.id);
                const activeIndex = steps.findIndex((item) => item.id === activeStep);
                const state = stepIndex === activeIndex ? 'active' : 'pending';

                return (
                  <li key={step.id} data-state={state}>
                    <span aria-hidden>{stepIndex + 1}</span>
                    <strong>{step.label}</strong>
                  </li>
                );
              })}
            </ol>
          </>
        ) : null}
        {bloque ? (
          <p className="bolt-preview-demarrage-bloque" data-testid="preview-demarrage-bloque" role="alert">
            {t(startPending ? 'idePanels.preview.startPending' : 'idePanels.preview.stalledBody')}
          </p>
        ) : null}
        {logs.length ? <pre data-testid="preview-loading-log">{journalLisible(logs)}</pre> : null}
        {onViewLogs ? (
          <button type="button" onClick={onViewLogs}>
            {t('idePanels.preview.viewLogs')}
          </button>
        ) : null}
        {bloque && onRelancer ? (
          <button type="button" data-testid="preview-demarrage-relancer" onClick={onRelancer}>
            {t('idePanels.preview.stalledRestart')}
          </button>
        ) : null}
      </div>
    </div>
  );
}

export function PreviewNotRunningState({
  detail,
  isRunning,
  logs,
  onRun,
  onReinstall,
  onViewLogs,
  runLabel,
}: {
  detail?: string;
  isRunning: boolean;
  logs: string[];
  onRun: () => void;
  onReinstall?: () => void;
  onViewLogs?: MouseEventHandler<HTMLButtonElement>;
  runLabel?: string;
}) {
  const { t } = useTranslation();

  return (
    <div className="bolt-preview-not-running" data-testid="preview-not-running-state">
      <div className="bolt-preview-not-running-card">
        <div className="bolt-preview-not-running-orbit" aria-hidden>
          <span />
          <span />
          <span />
          <Zap />
        </div>
        <div className="bolt-preview-not-running-copy">
          <span>{t('idePanels.preview.status')}</span>
          <h3>{t('idePanels.preview.notRunningTitle')}</h3>
          <p>{detail ?? t('idePanels.preview.notRunningBody')}</p>
        </div>
        <button type="button" onClick={onRun} disabled={isRunning} className="bolt-preview-not-running-run">
          {isRunning ? <span className="i-ph:circle-notch animate-spin" aria-hidden /> : <Zap aria-hidden />}
          <span>
            {runLabel ?? (isRunning ? t('idePanels.preview.startingPreview') : t('idePanels.preview.runPreview'))}
          </span>
        </button>
        {onViewLogs && (
          <button type="button" className="bolt-preview-not-running-secondary" onClick={onViewLogs}>
            {t('idePanels.preview.viewLogs')}
          </button>
        )}
        {(logs.length > 0 || onReinstall) && (
          <details className="vc-preview-diagnostics">
            <summary>{t('idePanels.preview.troubleshooting')}</summary>
            {logs.length > 0 ? <pre className="bolt-preview-not-running-log">{journalLisible(logs)}</pre> : null}
            {onReinstall ? (
              <button
                type="button"
                onClick={onReinstall}
                disabled={isRunning}
                className="bolt-preview-not-running-secondary"
                title={t('idePanels.preview.reinstallHelp')}
              >
                <span className="i-ph:arrows-clockwise" aria-hidden />
                <span>{t('idePanels.preview.reinstallDependencies')}</span>
              </button>
            ) : null}
          </details>
        )}
      </div>
    </div>
  );
}

function PreviewSplashSlide({ slide }: { slide: SplashSlide }) {
  const SlideIcon = slide.icon;

  if (slide.layout === 'tips-carousel') {
    return (
      <div className="bolt-preview-splash-content">
        {SlideIcon ? (
          <div className="bolt-preview-splash-icon" style={{ color: slide.color, backgroundColor: `${slide.color}18` }}>
            <SlideIcon aria-hidden />
          </div>
        ) : null}
        <h3>{slide.headline}</h3>
        <p>{slide.subtitle}</p>
        <RotatingPreviewTips color={slide.color} />
      </div>
    );
  }

  if (slide.layout === 'icon-grid') {
    return (
      <div className="bolt-preview-splash-content">
        <h3>{slide.headline}</h3>
        <p>{slide.subtitle}</p>
        <div className="bolt-preview-splash-grid">
          {slide.gridItems?.map((item) => {
            const ItemIcon = item.icon;

            return (
              <div key={item.label}>
                <ItemIcon style={{ color: slide.color }} aria-hidden />
                <span>{item.label}</span>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <div className="bolt-preview-splash-content">
      {SlideIcon ? (
        <div className="bolt-preview-splash-icon" style={{ color: slide.color, backgroundColor: `${slide.color}18` }}>
          <SlideIcon aria-hidden />
        </div>
      ) : null}
      <h3>{slide.headline}</h3>
      <p>{slide.subtitle}</p>
      {slide.stats ? (
        <div className="bolt-preview-splash-stats">
          {slide.stats.map((stat) => (
            <div key={stat.label}>
              <strong style={{ color: slide.color }}>{stat.value}</strong>
              <span>{stat.label}</span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function RotatingPreviewTips({ color }: { color: string }) {
  const { t } = useTranslation();
  const [tipIndex, setTipIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const reducedMotion = useReducedMotion();
  const previewTips = useMemo(() => getPreviewTips(t), [t]);

  useEffect(() => {
    // Freeze the tip rotation for reduced-motion users and while hovered.
    if (reducedMotion || paused) {
      return undefined;
    }

    const interval = window.setInterval(() => {
      setTipIndex((index) => (index + 1) % previewTips.length);
    }, 2400);

    return () => window.clearInterval(interval);
  }, [reducedMotion, paused]);

  return (
    <div
      className="bolt-preview-splash-tips"
      aria-hidden
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
    >
      {[0, 1, 2].map((offset) => {
        const tip = previewTips[(tipIndex + offset) % previewTips.length];
        const TipIcon = tip.icon;

        return (
          <div key={`${tip.text}-${offset}`} className={offset === 0 ? 'active' : undefined}>
            <TipIcon style={{ color: offset === 0 ? color : undefined }} aria-hidden />
            <span>{tip.text}</span>
          </div>
        );
      })}
    </div>
  );
}
