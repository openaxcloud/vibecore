/* eslint-disable import/order */
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { PublicationSaveError } from '~/lib/publication-save-error';
import { PreviewStopJournal, type PendingPreviewStop } from './preview-stop-intent';
import { importedWebCommand } from './imported-web-command';
import { requireMaterializedPreviewManifest } from './preview-manifest-materialization';
import { Octokit, type RestEndpointMethodTypes } from '@octokit/rest';
import { createSingleFlight } from '~/lib/ide/single-flight';
import { requestProjectArchive, takeInitialProjectArchive } from '~/lib/ide/initial-project-archive';
import type {
  CommandEvent,
  CommandRequest,
  FileWriteReceipt,
  RuntimeAdapter,
  WorkspaceSession,
} from '@vibecore/runtime-contract';
import fileSaver from 'file-saver';
import Cookies from 'js-cookie';
import JSZip from 'jszip';
import { atom, map, type MapStore, type ReadableAtom, type WritableAtom } from 'nanostores';
import { toast } from 'react-toastify';
import { confirmWriteWithinDeadline, WRITE_CONFIRMATION_TIMEOUT_MS } from '~/lib/runtime/confirm-write';
import { EditorStore } from './editor';
import { fileHistoryStore } from './fileHistory';
import { MessagesRecharges } from './messages-recharges';
import { FilesStore, type FileMap, type ProjectStorageFile, type SaveFileOptions } from './files';
import {
  appendWorkspaceLogLines,
  decodeArchiveEntry,
  doitArreterLePreview,
  isTransientCommandFailure,
  previewServerLooksRunning,
  type RaisonArretPreview,
  shouldUseExistingPreviewServer,
  workspaceNeedsReprovision,
} from './preview-recovery';
import { isPreviewHealthy, shouldAutoDismissPreviewAlert } from './preview-alert-autodismiss';
import { PreviewsStore } from './previews';
import { TerminalStore } from './terminal';
import type { EditorDocument, ScrollPosition } from '~/components/editor/codemirror/CodeMirrorEditor';
import { description } from '~/lib/persistence';
import {
  formatWorkbenchRuntimeCopy,
  getWorkbenchRuntimeCopy,
  type WorkbenchRuntimeKey,
} from '~/lib/i18n/catalogs/workbench-runtime';
import { getI18nInstance } from '~/lib/i18n/runtime';
import {
  deleteAgentPatchProposalRemote,
  fetchOpenAgentPatchProposals,
  isTerminalAgentPatchStatus,
  putAgentPatchProposal,
} from '~/lib/persistence/agentPatchProposalSync';
import { recordAgentRepairEvent } from '~/lib/persistence/agentRepairEventSync';
import { getRuntimeAdapter } from '~/lib/runtime/RuntimeAdapterProvider';
import { foldCommandExitCode } from '~/lib/runtime/command-exit';
import { workspaceLogLines } from '~/lib/runtime/workspace-command-log';
import { ActionRunner, actionApresReprise } from '~/lib/runtime/action-runner';
import { hasInstalledPreviewDependencies, type PreviewPackageManifest } from '~/lib/runtime/preview-dependencies';
import { buildPreviewManifestRepair } from '~/lib/runtime/preview-manifest';
import { runProjectDoctor } from '~/lib/runtime/project-doctor';
import { collectRuntimeTextFiles, isBinaryFilePath } from '~/lib/runtime/runtime-files';
import { withRuntimeRetry } from '~/lib/runtime/retry';
import { confirmAcceptedAgentFile, writeAcceptedAgentFile } from '~/lib/runtime/agent-file-write';
import { topologicallySortFileActions } from '~/lib/runtime/topological-apply';
import { workspaceEvents } from '~/lib/runtime/workspace-events';
import { reportOptTelemetry } from '~/lib/telemetry/report-opt-telemetry';
import type { ActionCallbackData, ArtifactCallbackData } from '~/lib/runtime/message-parser';
import {
  checkSourceImports,
  GeneratedFileJsonError,
  GeneratedFileSyntaxError,
  validateGeneratedFile,
  validateGeneratedFiles,
  MissingImportError,
  resolveImport,
  type GeneratedFile,
} from '~/services/agent/post-validate';
import type { ITerminal } from '~/types/terminal';
import { path } from '~/utils/path';
import { getCurrentChatId } from '~/utils/fileLocks';
import { unreachable } from '~/utils/unreachable';
import { GitLabApiService } from '~/lib/services/gitlabApiService';
import { WORK_DIR } from '~/utils/constants';
import {
  applyReviewableDiffHunks,
  buildReviewableDiffHunks,
  extractRelativePath,
  type ReviewableDiffHunk,
} from '~/utils/diff';
import { dropFailedPatchLogsForPath, isResolvedMissingImportPatchFailure } from '~/utils/agent-patch-logs';
import { canRetryAgentPatchAutomatically, canSupersedeFailedAgentPatch } from '~/utils/agent-auto-apply';
import { sanitizeFileContent } from '~/utils/sanitize-file-content';
import { isJsoncFile } from '~/utils/jsonc';
import { mergeJsonContent } from '~/lib/chat/merge-json-content';
import { describeAgentPatchFailure, type AgentPatchApplyStage } from './agent-patch-failure';
import { resolveFailedAgentPatchContent } from '~/lib/stores/agent-patch-fallback';
import {
  AgentPatchFloodGuard,
  patchContentFingerprint,
  type PatchAdmission,
} from '~/lib/stores/agent-patch-flood-guard';
import {
  decoderLane,
  observerEcrituresDeMessage,
  confirmerEcritureDeMessage,
  confirmationCouranteDuChemin,
  invaliderConfirmationDeMessage,
  reinitialiserConfirmationsEcriture,
} from '~/lib/runtime/agent-lane-writes';
import { reconcileRemoteWrite } from '~/lib/stores/reconcile-remote-write';
import { fusionnerATroisVoies } from '~/utils/fusion-a-trois-voies';
import { KeyedMutex } from '~/lib/common/keyed-mutex';
import { createSampler } from '~/utils/sampler';
import { syncWriteContent } from '~/lib/stores/workbench-sync';
import type { ActionAlert, DeployAlert, SupabaseAlert } from '~/types/actions';

const { saveAs } = fileSaver;

function workbenchText(key: WorkbenchRuntimeKey, values: Readonly<Record<string, string | number>> = {}): string {
  const i18n = getI18nInstance();
  const copy = getWorkbenchRuntimeCopy(i18n.resolvedLanguage ?? i18n.language);

  return formatWorkbenchRuntimeCopy(copy[key], values);
}

interface TurnCheckpoint {
  messageId: string;
  conversationId?: string;
  turnIndex?: number;
  label: string;
  statistiques: unknown;
}
type CheckpointResult = { ok: boolean; commitSha?: string };

export interface ArtifactState {
  id: string;
  messageId?: string;
  title: string;
  type?: string;
  closed: boolean;
  collectingBatch?: boolean;
  batchController?: AbortController;
  runner: ActionRunner;
  sourceVersion?: Promise<number | undefined>;
  confirmedWrites?: Map<string, { previous: string | null; content: string }>;
}

export type ArtifactUpdateState = Pick<ArtifactState, 'title' | 'closed'>;

type Artifacts = MapStore<Record<string, ArtifactState>>;
type PreviewCommand = {
  command: string;
  args: string[];
  label: string;
  cwd?: string;
  setupCommands?: PreviewCommand[];
};
export type PreviewServerState = {
  status: 'idle' | 'static' | 'starting' | 'running' | 'stopping' | 'error';
  command?: string;
  error?: string;
};

export type WorkbenchViewType = 'code' | 'diff' | 'preview' | 'git';
export type ProjectFilesPanelRequest = {
  open?: boolean;
  requestId: number;
};
export type AgentPatchProposalStatus = 'pending' | 'applying' | 'accepted' | 'rejected' | 'failed' | 'reverted';
export interface AgentPatchProposal {
  id: string;
  artifactId: string;
  messageId: string;
  actionId: string;
  filePath: string;
  relativePath: string;
  originalContent: string;
  proposedContent: string;
  hunks: ReviewableDiffHunk[];
  status: AgentPatchProposalStatus;
  createdAt: string;
  updatedAt: string;
  error?: string;
  validationDiagnostic?: ReturnType<typeof describeAgentPatchFailure> & { scope: 'file' | 'batch' };

  /** Structured local validation failure; never recovered by matching translated UI text. */
  missingImport?: { filePath: string; importSpecifier: string };

  /** At most one dependency-triggered retry for this emitted content. */
  dependencyRetryFingerprint?: number;

  /*
   * UN ÉTAT INTERMÉDIAIRE N'EST PAS UN ÉTAT FINAL.
   *
   * Mesuré en production le 2026-10-01, trois fois sur trois : en mode Agent,
   * une modification de fichier existant n'arrivait qu'en partie. La proposition
   * est créée dès les premiers morceaux du flux ; l'application automatique
   * l'acceptait aussitôt — elle écrivait le FRAGMENT — puis `skipAction`
   * marquait l'action « exécutée », et la vraie fermeture, porteuse du contenu
   * complet, était jetée par la garde `action.executed`. Résultat :
   * `index.html` réduit à deux lignes, page blanche, bandeau « fichiers
   * appliqués ».
   *
   * `enFlux` : la dernière mise à jour vient d'un morceau en flux — la
   * proposition n'est pas finie, on ne l'applique pas. Elle ne le redevient
   * qu'à la fermeture NON streamée de l'action.
   *
   * `tronquee` : cette fermeture vient du filet de fin de flux (écriture
   * interrompue en route) — le contenu est incomplet. Jamais appliquée
   * automatiquement ; elle reste dans la file de revue, visible, et le
   * rattrapage à la reprise la complète quand la réponse entière revient.
   */
  enFlux?: boolean;
  awaitingBatch?: boolean;

  /** This proposal belongs to a stopped batch. Keep the diff for inspection only. */
  stopped?: boolean;
  tronquee?: boolean;

  /*
   * CE QUE L'AGENT AVAIT LU, ET QUAND.
   *
   * `originalContent` est le fichier au PREMIER MORCEAU de l'action — or l'agent
   * a lu le projet plus tôt, à l'envoi de la demande. Un enregistrement de
   * l'utilisateur entre les deux est dans `originalContent` mais pas dans la
   * version de l'agent : la comparer à `originalContent` ferait passer sa
   * disparition pour une modification voulue par l'agent.
   *
   * `contenuLu` : le fichier tel que l'agent l'a lu (base de la fusion à trois
   * voies) ; `lueA` : l'instant de cette lecture, sur l'horloge des
   * enregistrements de l'utilisateur.
   *
   * `conflit` : la modification de l'agent ne se combine pas avec ce que
   * l'utilisateur a enregistré depuis. Rien n'a été écrit ; la proposition
   * attend la revue, jamais appliquée automatiquement.
   */
  contenuLu?: string;
  lueA?: number;
  conflit?: boolean;

  /*
   * RELUE DE LA BASE à la réouverture : née dans une page précédente, souvent
   * d'un tour interrompu. Ce qui la qualifiait là-bas (`enFlux`, `tronquee`,
   * `conflit`) n'est pas en base — elle peut être un fragment, ou la version
   * que l'utilisateur avait écartée. Jamais appliquée automatiquement : elle
   * attend la revue. Mesuré le 2026-10-01 (tour coupé à 12:19) : une
   * proposition figée en `applying`, une autre `pending` pour un fichier absent
   * de la réponse finale.
   */
  relueDeLaBase?: boolean;
}

const WORKSPACE_LOG_LIMIT = 500;
const WORKSPACE_LOG_FLUSH_INTERVAL_MS = 100;

// Retry transient package-manager failures only after a confirmed process exit.
const PREVIEW_SETUP_RETRY_ATTEMPTS = 3;
const PREVIEW_SETUP_RETRY_BASE_DELAY_MS = 1000;

/*
 * Sampling window for the AI streaming-action runner. Each token chunk
 * carries a partial action update; running them all would saturate the
 * preview filesystem with intermediate writes. 100 ms keeps the UI
 * responsive (≈10 updates/s feels live) while collapsing the dozens of
 * chunks that arrive within a single render frame into a single apply.
 */
const ACTION_STREAM_SAMPLE_INTERVAL_MS = 100;

const PROJECT_STORAGE_SYNC_EXCLUDED_DIRECTORIES = new Set([
  '.git',
  '.next',
  '.turbo',
  '.vite',
  '.cache',
  'build',
  'coverage',
  'dist',
  'node_modules',
  'out',
]);

const PROJECT_STORAGE_SYNC_EXCLUDED_FILES = new Set(['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', '.DS_Store']);
const PROJECT_STORAGE_SYNC_MAX_FILE_BYTES = 512_000;
const PROJECT_STORAGE_SYNC_MAX_TOTAL_BYTES = 4_000_000;
const PROJECT_ARCHIVE_TEXT_DECODER = new TextDecoder('utf-8', { fatal: true });
const PROJECT_ARCHIVE_DECODE_CONCURRENCY = 4;
const hotData = import.meta.hot?.data ?? {};

/*
 * Encode raw bytes as standard base64. Chunked through String.fromCharCode so a
 * large asset can't blow the argument-count limit, and falls back to Buffer in
 * non-browser (SSR/test) contexts where btoa is absent. Mirrors the
 * base64ToUint8Array reader in FileTree (plain atob-decodable base64).
 */
function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = '';

  const CHUNK_SIZE = 0x8000;

  for (let index = 0; index < bytes.length; index += CHUNK_SIZE) {
    const chunk = bytes.subarray(index, index + CHUNK_SIZE);
    binary += String.fromCharCode(...chunk);
  }

  if (typeof btoa === 'function') {
    return btoa(binary);
  }

  return Buffer.from(binary, 'binary').toString('base64');
}

type PreviewStartOptions = {
  forceInstall?: boolean;
  forceRestart?: boolean;
  intent?: 'user';
  onDevCommandEvent?: (event: CommandEvent, command: string) => void;
};

class PreviewStartCancelled extends Error {}

export class WorkbenchStore {
  /*
   * Hydration mutates this instance; share only its in-flight calls, never a
   * completed result or another store's hydration success.
   */
  #projectStorageFilesInFlight = createSingleFlight<boolean>();
  #runtime: RuntimeAdapter = getRuntimeAdapter();
  #runtimeWriteDestination: string | undefined;
  #projectStorageBinding = 0;
  #editorOrigins = new Map<
    string,
    { binding: number; version: number; content: string; localContent: string; epoch: number; path: string }
  >();
  #snapshotFileViewEpoch = 0;
  #selectedFileReadVersion = 0;
  #snapshotRefreshScope?: () => boolean;
  #pendingWorkspaceActions = new Set<{
    projectId: string;
    workspaceId?: string;
    kind: 'restore' | 'publish';
  }>();
  #projectStorageSaveVersions = new Map<string, number>();
  #previewsStore = new PreviewsStore(this.#runtime);
  #filesStore = new FilesStore(this.#runtime);
  #editorStore = new EditorStore(this.#filesStore);
  #terminalStore = new TerminalStore(this.#runtime);

  /*
   * RÉSOLUTION DU CONFLIT, 2026-09-30 : les deux côtés gardent leur apport.
   * Cette branche remplace le `Set` par `MessagesRecharges` ; `main` ajoute
   * `#messagesRattrapes`, qui est un champ DISTINCT et toujours utilisé
   * (3 occurrences). Prendre un seul côté aurait silencieusement supprimé
   * l'autre — c'est exactement la perte que la règle 24 vise.
   */
  #reloadedMessages = new MessagesRecharges();

  /*
   * Messages dont la réponse a été RATTRAPÉE depuis le serveur après une
   * coupure (voir `autoriserLaReprise`). Seuls leurs fichiers interrompus
   * peuvent être réécrits.
   */
  #messagesRattrapes = new Set<string>();

  /** Voir `reprendreLeTourInterrompu`. */
  #toursInterrompusARevoir = new Map<string, string | undefined>();
  #proposalHydration?: { controller: AbortController; result: Promise<boolean> };
  #previewStartPromise: Promise<string> | undefined;

  /*
   * Synchronous in-flight guard: #previewStartPromise is only set late (after the
   * install/detect awaits), so two concurrent startPreviewServer calls could both
   * pass that check and launch two dev servers. This flag is set synchronously at
   * entry to dedup them.
   */
  #previewRunEpoch = 0;
  #previewIntentProject: string | undefined;
  #previewWorkspace?: string;
  #pendingStops = new PreviewStopJournal();

  hasPendingPreviewStop() {
    return Boolean(this.#pendingStops.get(this.#previewIntentProject ?? ''));
  }

  #stoppedPreviewProjects = new Set<string>();
  #previewStopPromise: Promise<number> | undefined;
  previewStoppedByUser = atom(false);
  stoppedWorkspace = atom<{ projectId: string; id: string } | undefined>(undefined);
  #workspaceStopKey = '';
  #workspaceResume?: () => Promise<void>;
  #resumingPreview?: () => Promise<void>;
  #previewStreamEpoch?: number;
  #previewStarting = false;
  #previewCommandRunning = false;
  #projectId: string | undefined;

  // Cleanup temporarily unbinds the project; retain the owner of editor buffers.
  #filesProjectId: string | undefined;
  #singleHtmlArchive?: { projectId: string; binding: number; viewEpoch: number; version: number; content: string };
  #autosaveTimers = new Map<string, ReturnType<typeof setTimeout>>();

  /*
   * Coalesce workspace-log appends. A streamed install/build emits hundreds of
   * lines in a burst; a workspaceLogs.set() per line re-rendered the whole IDE
   * shell on every line. We buffer incoming lines and flush them on a short timer
   * (mirroring the PORT_REFRESH_THROTTLE pattern), collapsing a burst into a
   * handful of store updates.
   */
  #pendingWorkspaceLogLines: string[] = [];
  #workspaceLogFlushTimer: ReturnType<typeof setTimeout> | undefined;

  artifacts: Artifacts = hotData.artifacts ?? map({});

  showWorkbench: WritableAtom<boolean> = hotData.showWorkbench ?? atom(false);
  currentView: WritableAtom<WorkbenchViewType> = hotData.currentView ?? atom('code');
  unsavedFiles: WritableAtom<Set<string>> = hotData.unsavedFiles ?? atom(new Set<string>());
  actionAlert: WritableAtom<ActionAlert | undefined> = hotData.actionAlert ?? atom<ActionAlert | undefined>(undefined);
  supabaseAlert: WritableAtom<SupabaseAlert | undefined> =
    hotData.supabaseAlert ?? atom<SupabaseAlert | undefined>(undefined);
  deployAlert: WritableAtom<DeployAlert | undefined> = hotData.deployAlert ?? atom<DeployAlert | undefined>(undefined);
  modifiedFiles = new Set<string>();

  // Scope pending receipts by project binding so a late save cannot affect another project.
  #pendingFileSaves = new Map<string, number>();

  // A local autosave or a publication flush cannot acknowledge a pending or rejected editor import.
  #unconfirmedEditorFiles = new Set<string>();
  artifactIdList: string[] = [];
  workspaceStatus: WritableAtom<WorkspaceSession | undefined> =
    hotData.workspaceStatus ?? atom<WorkspaceSession | undefined>(undefined);
  workspaceLoading: WritableAtom<boolean> = hotData.workspaceLoading ?? atom(false);
  workspaceError: WritableAtom<string | undefined> = hotData.workspaceError ?? atom<string | undefined>(undefined);
  workspaceLogs: WritableAtom<string[]> = hotData.workspaceLogs ?? atom<string[]>([]);
  previewServerState: WritableAtom<PreviewServerState> =
    hotData.previewServerState ?? atom<PreviewServerState>({ status: 'idle' });

  /**
   * True once the file map has been CONFIRMED hydrated (loaded from the runtime
   * or project storage at least once) for the currently-configured project.
   * Reset to false on every project switch and flipped back to true when a load
   * settles. The pending-prompt replay gate keys off this so a not-yet-loaded
   * empty snapshot is never mistaken for an ungenerated project (which would
   * regenerate over an existing app on reopen).
   */
  filesHydrated: WritableAtom<boolean> = hotData.filesHydrated ?? atom(false);
  projectFilesPanelOpen: WritableAtom<boolean> = hotData.projectFilesPanelOpen ?? atom(true);
  projectFilesPanelRequest: WritableAtom<ProjectFilesPanelRequest | undefined> =
    hotData.projectFilesPanelRequest ?? atom<ProjectFilesPanelRequest | undefined>(undefined);
  agentPatchReviewRequired: WritableAtom<boolean> = hotData.agentPatchReviewRequired ?? atom<boolean>(false);

  /*
   * Per-filePath self-repair progress mirrored from the
   * `agent:self-repair:progress` workspace event. Keyed by the action's
   * runtime-relative path; the MessagePatchReview surface looks up
   * `proposal.relativePath` in this map to surface the "Self-repair
   * attempt N/M…" banner on the matching InlineFileActionDiff card.
   */
  agentPatchSelfRepair: MapStore<Record<string, { attempt: number; maxAttempts: number; errorMessage?: string }>> =
    hotData.agentPatchSelfRepair ??
    map<Record<string, { attempt: number; maxAttempts: number; errorMessage?: string }>>({});
  agentPatchProposals: MapStore<Record<string, AgentPatchProposal>> =
    hotData.agentPatchProposals ?? map<Record<string, AgentPatchProposal>>({});
  quotaWarning: WritableAtom<string | undefined> = hotData.quotaWarning ?? atom<string | undefined>(undefined);
  billingUpgradePrompt: WritableAtom<string | undefined> =
    hotData.billingUpgradePrompt ?? atom<string | undefined>(undefined);
  #snapshottedArtifacts = new Set<string>();

  /** Last DEFINED project the artifacts belong to — see configureProject. */
  #artifactsProjectId: string | undefined;

  #agentPatchOriginals = new Map<string, string>();

  /*
   * Une horloge, pas `Date.now()` : un enregistrement et une lecture dans la
   * même milliseconde doivent rester ordonnés.
   */
  #horloge = 0;
  #lectureDeLAgent: {
    fichiers: ReturnType<FilesStore['files']['get']>;
    instant: number;
    sourceVersion?: Promise<number | undefined>;
  } | null = null;

  /** Dernier enregistrement de l'UTILISATEUR, par fichier, sur `#horloge`. */
  #enregistrementsUtilisateur = new Map<string, number>();

  /** Fichiers que l'agent est en train d'enregistrer : ces `saveFile` ne sont pas ceux de l'utilisateur. */
  #enregistrementsDeLAgent = new Set<string>();

  /*
   * Serializes agent-patch applies per file path so two multi-agent lanes never
   * apply to the same file (package.json, index.html) at once — the interleave
   * that surfaced as "Remote file changed since it was loaded".
   */
  #agentPatchApplyMutex = new KeyedMutex();

  /*
   * BUG-SELFREPAIR-RUNAWAY-LOOP-001 — bounded admission for the proposal /
   * silent auto-apply pipeline. The generator re-emits file actions with fresh
   * actionIds for identical content (measured: ~90 duplicate proposals for one
   * CSS file in a single run); without this guard every duplicate became a new
   * pending proposal, the auto-applier accepted each one ("AI patch accepted"
   * ×90), and follow-up commands — including `start` — stayed starved behind
   * the never-draining review queue.
   */
  #agentPatchFloodGuard = new AgentPatchFloodGuard();

  /** Paths whose duplicate-skip has already been logged (one line, not a storm). */
  #agentPatchSkipLogged = new Set<string>();

  /** Halt escalations already surfaced (per scope/path), to alert exactly once. */
  #agentPatchHaltAlerted = new Set<string>();

  /**
   * `start` actions skipped because proposals were open for their artifact.
   * Re-dispatched (via the tracked startPreviewServer launcher) as soon as the
   * artifact's review queue drains — before this, the skipped start was marked
   * "complete" ("Start application — Done") while `npm run dev` never ran.
   */
  #deferredStartArtifacts = new Map<string, Set<string>>();
  #deferredRefreshArtifacts = new Map<string, { enregistrer: boolean; interrupted?: boolean }>();
  #runtimeFilesLoadedProjectId: string | undefined;
  #globalExecutionQueue = Promise.resolve();
  constructor() {
    if (import.meta.hot) {
      const writableHot = import.meta.hot as unknown as { data?: Record<string, unknown> };
      const writableHotData = (writableHot.data ??= {});

      writableHotData.artifacts = this.artifacts;
      writableHotData.unsavedFiles = this.unsavedFiles;
      writableHotData.showWorkbench = this.showWorkbench;
      writableHotData.currentView = this.currentView;
      writableHotData.agentPatchReviewRequired = this.agentPatchReviewRequired;
      writableHotData.agentPatchProposals = this.agentPatchProposals;
      writableHotData.agentPatchSelfRepair = this.agentPatchSelfRepair;
      writableHotData.actionAlert = this.actionAlert;
      writableHotData.supabaseAlert = this.supabaseAlert;
      writableHotData.deployAlert = this.deployAlert;
      writableHotData.workspaceStatus = this.workspaceStatus;
      writableHotData.workspaceLoading = this.workspaceLoading;
      writableHotData.workspaceError = this.workspaceError;
      writableHotData.workspaceLogs = this.workspaceLogs;
      writableHotData.previewServerState = this.previewServerState;
      writableHotData.filesHydrated = this.filesHydrated;
      writableHotData.projectFilesPanelOpen = this.projectFilesPanelOpen;
      writableHotData.projectFilesPanelRequest = this.projectFilesPanelRequest;
      writableHotData.quotaWarning = this.quotaWarning;
      writableHotData.billingUpgradePrompt = this.billingUpgradePrompt;

      // Ensure binary files are properly preserved across hot reloads
      const filesMap = this.files.get();

      for (const [path, dirent] of Object.entries(filesMap)) {
        if (dirent?.type === 'file' && dirent.isBinary && dirent.content) {
          // Make sure binary content is preserved
          this.files.setKey(path, { ...dirent });
        }
      }
    }

    workspaceEvents.on('agent:self-repair:progress', ({ filePath, status }) => {
      if (status) {
        this.agentPatchSelfRepair.setKey(filePath, status);
      } else {
        const current = { ...this.agentPatchSelfRepair.get() };

        if (filePath in current) {
          delete current[filePath];
          this.agentPatchSelfRepair.set(current);
        }
      }
    });

    /*
     * Mirror each terminal self-repair outcome to the durable audit log so the
     * repair review UI survives a reload. Best-effort: the sync helper swallows
     * failures, and we only fire when a project is bound (Bolt standalone has
     * no projectId / no API route).
     */
    workspaceEvents.on('agent:self-repair:event', ({ filePath, outcome, attempt, validationError, repairError }) => {
      const projectId = this.#projectId;

      if (!projectId) {
        return;
      }

      void recordAgentRepairEvent(projectId, {
        relativePath: filePath,
        outcome,
        attempt,
        validationError,
        repairError,
      });
    });

    /*
     * Forward each diff-edit apply outcome to the server telemetry sink so the
     * estimatedTokensSaved is greppable in prod pod logs (`opt.telemetry`), not
     * just the browser console. Fire-and-forget + best-effort — the helper never
     * throws and never blocks the apply path; `hunkStatuses` is dropped server-side.
     */
    workspaceEvents.on('agent:diff-edit:apply', (payload) => {
      reportOptTelemetry({
        type: 'diff-edit-apply',
        chatId: this.#projectId ?? undefined,
        outcome: payload.outcome,
        filePath: payload.filePath,
        blockCount: payload.blockCount,
        addedLines: payload.addedLines,
        removedLines: payload.removedLines,
        hunkCount: payload.hunkCount,
        fellBackToFullFile: payload.fellBackToFullFile,
        failureKind: payload.failureKind,
        estimatedTokensSaved: payload.estimatedTokensSaved,
      });
    });

    /*
     * BUG-UX-PREVIEW-ERROR-STICKY — la carte « Erreur d'aperçu » se retire toute
     * seule quand l'aperçu redevient sain. Détection par FRONT malade → sain sur
     * le store des previews (un port `ready` réapparaît) : voir
     * preview-alert-autodismiss.ts pour la règle exacte et pourquoi une alerte
     * posée pendant que l'aperçu est déjà sain n'est jamais balayée.
     */
    let previewWasHealthy = isPreviewHealthy(this.previews.get());

    this.previews.subscribe((previews) => {
      const previewIsHealthy = isPreviewHealthy(previews);

      if (
        shouldAutoDismissPreviewAlert({
          wasHealthy: previewWasHealthy,
          isHealthy: previewIsHealthy,
          alert: this.actionAlert.get(),
        })
      ) {
        this.actionAlert.set(undefined);
      }

      previewWasHealthy = previewIsHealthy;
    });
  }

  requestProjectFilesPanel(open?: boolean) {
    this.projectFilesPanelRequest.set({ open, requestId: Date.now() });
  }

  /** Capture the existing binding, including same-adapter project switches. */
  captureRuntimeScope() {
    const binding = this.#projectStorageBinding;
    const runtime = this.#runtime;
    const projectId = this.#projectId;

    return () => binding === this.#projectStorageBinding && runtime === this.#runtime && projectId === this.#projectId;
  }

  configureRuntime(runtime: RuntimeAdapter, projectId?: string, workspaceId?: string) {
    const workspaceChanged =
      projectId && projectId === this.#previewIntentProject && workspaceId !== this.#previewWorkspace;
    this.#previewWorkspace = workspaceId;

    if (workspaceChanged) {
      this.#previewIntentProject = undefined;
    }

    // Restore before binding: a reload must not open a watcher for a stopped preview.
    if (projectId && projectId !== this.#previewIntentProject) {
      this.#previewsStore.setObservationEnabled(false);
      this.#restorePreviewStopIntent(projectId);
    }

    const key = JSON.stringify([projectId, workspaceId]);

    if (projectId && key !== this.#workspaceStopKey) {
      this.#workspaceResume = undefined;
      this.#workspaceStopKey = key;

      let stoppedId: string | null = null;

      try {
        stoppedId = sessionStorage.getItem('vibecore.workspace-stop:' + key);
      } catch {
        // Session storage can be disabled.
      }

      const previouslyStopped = this.stoppedWorkspace.get();
      this.stoppedWorkspace.set(stoppedId ? { projectId, id: stoppedId } : undefined);

      if (stoppedId || previouslyStopped?.projectId === projectId) {
        this.previewStoppedByUser.set(
          Boolean(stoppedId) || this.hasPendingPreviewStop() || this.#stoppedPreviewProjects.has(projectId),
        );
      }
    }

    if (runtime !== this.#runtime) {
      if (this.hasPendingPreviewStop()) {
        this.previewServerState.set({
          status: 'error',
          error: workbenchText('workbenchRuntime.preview.stopUnconfirmed'),
        });
        this.previewStoppedByUser.set(true);
      }

      this.#previewRunEpoch++;
      this.#previewStopPromise = undefined;
      this.#previewStarting = false;
      this.#previewStartPromise = undefined;
      this.#previewCommandRunning = false;
    }

    /*
     * Remote adapters are recreated during workspace attachment. Their project
     * destination remains the same, so in-flight disk writes must keep their
     * queue across that rebind. The local runtime is shared across projects;
     * unknown destinations stay conservatively serialized in FilesStore.
     */
    const writeDestination =
      runtime.mode === 'remote-kubernetes' && projectId ? `remote-project:${projectId}` : undefined;

    if (this.#runtime === runtime && this.#runtimeWriteDestination === writeDestination) {
      this.#previewsStore.setObservationEnabled(!this.previewStoppedByUser.get());
      return;
    }

    reinitialiserConfirmationsEcriture();
    this.#projectStorageBinding++;
    this.#projectStorageSaveVersions.clear();
    this.#runtime = runtime;
    this.#runtimeWriteDestination = writeDestination;
    this.#enregistrementsDeLAgent.clear();
    this.#previewsStore.setRuntime(runtime);
    this.#previewsStore.setObservationEnabled(!this.previewStoppedByUser.get());
    this.#filesStore.setRuntime(runtime, writeDestination);
    this.#terminalStore.setRuntime(runtime);

    /*
     * REBIND the artifacts already on screen, do not wipe them.
     *
     * The provider rebuilds its adapter whenever the workspace id changes —
     * typically once the workspace is created just after the first mount. This
     * used to `artifacts.set({})`, which blanked every rendered artifact in the
     * transcript: the « Créer package.json … Terminé » lists vanished from a
     * conversation that had already been parsed. Dev builds hid it because
     * `useMessageParser` does a full reset + reparse on every call there
     * (`import.meta.env.DEV`); production builds never reparse, so the loss was
     * permanent until the next message. Measured on the production E2E gate,
     * commit fafed25: rows present, then 0 within 800 ms, no message change.
     *
     * Runners keep their recorded actions and simply execute through the new
     * adapter from now on. A change of PROJECT still wipes — see configureProject.
     */
    for (const artifact of Object.values(this.artifacts.get())) {
      artifact.runner.setRuntime(runtime);
    }

    this.#snapshottedArtifacts.clear();
  }

  #restorePreviewStopIntent(projectId?: string) {
    if (projectId && projectId !== this.#previewIntentProject) {
      this.#previewRunEpoch++;
      this.#previewStopPromise = undefined;
      this.#previewStarting = false;
      this.#previewCommandRunning = false;
      this.#previewStartPromise = undefined;
      this.#previewIntentProject = projectId;

      const pending = this.hasPendingPreviewStop();
      this.previewServerState.set(
        pending
          ? { status: 'error', error: workbenchText('workbenchRuntime.preview.stopUnconfirmed') }
          : { status: 'idle' },
      );

      let stopped = pending || this.#stoppedPreviewProjects.has(projectId);

      try {
        stopped ||= sessionStorage.getItem(`vibecore.preview-stopped:${projectId}`) === '1';
      } catch {
        /* Storage may be unavailable; the in-memory intent remains authoritative. */
      }
      this.previewStoppedByUser.set(stopped);
    }
  }

  configureProject(projectId?: string) {
    const changed = this.#projectId !== projectId;

    if (changed) {
      for (const cancel of this.#checkpointWaiters.values()) {
        cancel(true);
      }
      this.#lectureDeLAgent = null;
    }

    if (!projectId && changed && this.hasPendingPreviewStop()) {
      this.#previewRunEpoch++;
      this.#previewStopPromise = undefined;
      this.previewServerState.set({
        status: 'error',
        error: workbenchText('workbenchRuntime.preview.stopUnconfirmed'),
      });
    }

    const changedFileProject = Boolean(projectId && this.#filesProjectId && projectId !== this.#filesProjectId);
    const preserveEditorState = Boolean(this.#filesProjectId) && !changedFileProject;

    if (projectId && projectId !== this.#previewIntentProject) {
      this.#previewWorkspace = undefined;
    }

    this.#projectId = projectId;

    this.#restorePreviewStopIntent(projectId);
    this.#previewsStore.setObservationEnabled(!this.previewStoppedByUser.get());

    if (changedFileProject) {
      /*
       * A shared runtime can survive a project switch. Invalidate its old reads
       * and watchers too, before restoring a same-path selection for this project.
       */
      // Invalidate reads without losing the destination queue across A → B → A.
      this.#runtimeWriteDestination =
        this.#runtime.mode === 'remote-kubernetes' && projectId ? `remote-project:${projectId}` : undefined;
      this.#filesStore.setRuntime(this.#runtime, this.#runtimeWriteDestination);
      this.#editorStore.setDocuments({});
      this.#editorStore.setSelectedFile(undefined);
    }

    if (projectId) {
      this.#filesProjectId = projectId;
    }

    // Bind per-file History (append-only, independent of Git) to this project.
    fileHistoryStore.configure(projectId);

    if (changed) {
      this.#projectStorageBinding++;
      this.#projectStorageSaveVersions.clear();
      this.#runtimeFilesLoadedProjectId = undefined;
      this.filesHydrated.set(false);
      this.#reloadedMessages.oublier();
    }

    /*
     * Another project's transcript has nothing to do with this one's artifacts —
     * but ONLY a switch to a DIFFERENT project wipes them. The provider's effect
     * cleanup calls `configureProject(undefined)` on every re-run (a runtime
     * rebind, a StrictMode remount) right before binding the SAME project again:
     * treating that `undefined` hop as a change would wipe the transcript's
     * artifacts on the exact path `configureRuntime` stopped wiping.
     */
    if (projectId && this.#artifactsProjectId && projectId !== this.#artifactsProjectId) {
      this.#parsedTurns.clear();
      this.#turnCheckpoints.clear();
      this.artifacts.set({});
      this.artifactIdList = [];
      this.#snapshottedArtifacts.clear();
    }

    if (projectId) {
      this.#artifactsProjectId = projectId;
    }

    if (changed) {
      /*
       * Clear per-project state before (re)hydrating. The workbench is a module
       * singleton, so without this reset project A's pending patch proposals,
       * their captured original contents, the self-repair tracker, and the
       * unsaved-file set all leak into project B — and #hydrateAgentPatchProposals
       * merges (setKey) project B's proposals on top of the stale A entries.
       * Accepting a leaked proposal would then apply A's diff against B's files.
       */
      this.#resetProjectScopedState(!preserveEditorState);
    }

    /*
     * Hydrate the AgentPatchProposal queue from the server every time the
     * workbench rebinds to a different project. The fetch is best-effort
     * and runs in the background. Only recovery of an interrupted file waits
     * for the persisted proposals before deciding whether to write one.
     */
    if (changed) {
      this.#proposalHydration?.controller.abort();
      this.#proposalHydration = undefined;

      if (projectId) {
        const controller = new AbortController();
        this.#proposalHydration = {
          controller,
          result: this.#hydrateAgentPatchProposals(projectId, controller.signal),
        };
      }
    }
  }

  #resetProjectScopedState(clearUnsavedFiles = true) {
    reinitialiserConfirmationsEcriture();
    this.agentPatchProposals.set({});
    this.#enregistrementsDeLAgent.clear();
    this.#agentPatchOriginals.clear();
    this.#agentPatchFloodGuard.reset();
    this.#agentPatchSkipLogged.clear();
    this.#agentPatchHaltAlerted.clear();
    this.#deferredStartArtifacts.clear();
    this.#deferredRefreshArtifacts.clear();
    this.agentPatchSelfRepair.set({});

    if (clearUnsavedFiles) {
      this.#unconfirmedEditorFiles.clear();
      this.unsavedFiles.set(new Set<string>());
    }

    /*
     * Cancel pending autosave timers from the previous project/runtime. Left
     * running, a stale timer fires after the workbench re-binds and writes the
     * old project's buffered content into the NEW project's runtime (data
     * corruption), and leaks a timer per switch.
     */
    for (const timer of this.#autosaveTimers.values()) {
      clearTimeout(timer);
    }

    this.#autosaveTimers.clear();

    /*
     * Drop any buffered workspace-log lines and the pending flush timer from the
     * previous project/runtime. Left alone, a timer scheduled by project A fires
     * after the provider resets workspaceLogs to [] for project B and flushes
     * A's buffered lines into B's freshly-reset log atom (cross-project log
     * leak), and the stale buffer/timer persist across switches.
     */
    if (this.#workspaceLogFlushTimer) {
      clearTimeout(this.#workspaceLogFlushTimer);
      this.#workspaceLogFlushTimer = undefined;
    }

    this.#pendingWorkspaceLogLines = [];
  }

  async #hydrateAgentPatchProposals(projectId: string, signal: AbortSignal) {
    const proposals = await fetchOpenAgentPatchProposals(projectId, signal);

    if (!proposals || signal.aborted || this.#projectId !== projectId) {
      return false;
    }

    for (const proposal of proposals) {
      const existing = this.agentPatchProposals.get()[proposal.id];

      if (existing && existing.updatedAt >= proposal.updatedAt) {
        /*
         * Local copy is at least as fresh — typically because the streaming
         * action runner re-created the proposal between our fetch firing
         * and resolving. Don't clobber the more recent local state.
         */
        continue;
      }

      /*
       * `applying` relu de la base : aucune page ne l'applique (celle qui le
       * faisait a disparu, son dernier envoi avec elle). Il redevient
       * acceptable — sinon `acceptAgentPatchProposal` l'ignore pour toujours.
       */
      this.agentPatchProposals.setKey(proposal.id, {
        ...proposal,
        status: proposal.status === 'applying' ? 'pending' : proposal.status,
        relueDeLaBase: true,
      });
      this.#agentPatchOriginals.set(proposal.id, proposal.originalContent);
    }

    this.#retryResolvedMissingImportFailures();

    return true;
  }

  /*
   * Interrupted-turn recovery belongs to the tab. A terminal proposal has already
   * been removed from the server queue, even if its file has since changed.
   */
  #processedProposalKey(messageId: string, proposalId: string) {
    return 'vibecore.processed-proposal:' + JSON.stringify([this.#projectId, messageId, proposalId]);
  }

  #proposalDigest(path: string, content: string) {
    return bytesToHex(sha256(JSON.stringify([path, content])));
  }

  #wasProcessed(data: ActionCallbackData) {
    if (!this.#projectId || !data.messageId || data.action.type !== 'file') {
      return false;
    }

    const proposalId = data.artifactId + ':' + data.actionId;
    const digest = this.#proposalDigest(data.action.filePath, data.action.content);

    if (sessionStorage.getItem(this.#processedProposalKey(data.messageId, proposalId)) === digest) {
      return true;
    }

    /*
     * Restored transcripts carry the API's conversation-scoped aiTranscriptMessageId.
     * Only translate the message prefix. Keep the lane, artifact and action indices exact.
     */
    const parent = decoderLane(data.messageId)?.messageId ?? data.messageId;
    const conversation = this.#toursInterrompusARevoir.get(parent);

    if (!conversation || !/^aimsg_[0-9a-f]{32}$/.test(parent) || !data.artifactId.startsWith(data.messageId + '-')) {
      return false;
    }

    const suffix = proposalId.slice(parent.length);
    const lane = data.messageId.slice(parent.length);

    for (const key of Object.keys(sessionStorage)) {
      const prefix = 'vibecore.processed-proposal:';

      if (!key.startsWith(prefix) || sessionStorage.getItem(key) !== digest) {
        continue;
      }

      const tuple: unknown = JSON.parse(key.slice(prefix.length));

      if (!Array.isArray(tuple) || tuple[0] !== this.#projectId || typeof tuple[1] !== 'string') {
        continue;
      }

      const clientId = decoderLane(tuple[1])?.messageId ?? tuple[1];

      if (
        clientId &&
        key === this.#processedProposalKey(clientId + lane, clientId + suffix) &&
        'aimsg_' + bytesToHex(sha256(conversation + ':' + clientId)).slice(0, 32) === parent
      ) {
        return true;
      }
    }

    return false;
  }

  #syncAgentPatchProposalToServer(proposalId: string) {
    const projectId = this.#projectId;

    if (!projectId) {
      return;
    }

    const proposal = this.agentPatchProposals.get()[proposalId];

    if (!proposal) {
      void deleteAgentPatchProposalRemote(projectId, proposalId);
      return;
    }

    if (isTerminalAgentPatchStatus(proposal.status)) {
      try {
        sessionStorage.setItem(
          this.#processedProposalKey(proposal.messageId, proposalId),
          this.#proposalDigest(proposal.relativePath, proposal.proposedContent),
        );
      } catch {
        // Session storage can be unavailable for this browser.
      }
      void deleteAgentPatchProposalRemote(projectId, proposalId);

      return;
    }

    // Stream deltas update the local preview. Only the closed file is ready for review after a reload.
    if (!proposal.enFlux && !proposal.tronquee) {
      void putAgentPatchProposal(projectId, proposal);
    }
  }

  async loadRuntimeFiles(rootPath = '.', options: { reparer?: boolean } = {}) {
    const binding = this.#projectStorageBinding;
    const projectId = this.#projectId;

    const viewEpoch = this.#snapshotFileViewEpoch;
    const viewIsCurrent = () => viewEpoch === this.#snapshotFileViewEpoch;

    let runtimeError: unknown;

    try {
      await this.#filesStore.reloadFromRuntime(rootPath, options, viewIsCurrent);
    } catch (error) {
      runtimeError = error;
    }

    if (!viewIsCurrent() || binding !== this.#projectStorageBinding || projectId !== this.#projectId) {
      return;
    }

    if (runtimeError || (this.#projectId && this.#filesStore.filesCount === 0)) {
      const loadedFromProjectStorage = await this.loadProjectStorageFiles().catch((error) => {
        if (runtimeError) {
          throw runtimeError;
        }

        throw error;
      });

      if (loadedFromProjectStorage) {
        return;
      }

      if (runtimeError) {
        throw runtimeError;
      }
    }

    if (!viewIsCurrent() || binding !== this.#projectStorageBinding || projectId !== this.#projectId) {
      return;
    }

    this.setDocuments(this.files.get());
    this.#runtimeFilesLoadedProjectId = this.#projectId;
    this.#markFilesHydrated(this.#projectId);
    this.#retryResolvedMissingImportFailures();
  }

  /*
   * BUG-PANEL-ZIP-005 — cette méthode télécharge l'archive ENTIÈRE du projet
   * (5,07 Mio décodés sur un projet de 401 fichiers, mesuré en production).
   * Elle est appelée depuis deux chemins qui partent en même temps à froid :
   * l'hydratation prévue par `ProjectWorkspaceProvider`, et le repli de
   * `loadRuntimeFiles` — lequel ne voit aucun fichier PRÉCISÉMENT parce que la
   * première est encore en vol. Mesuré : 14 ms d'écart, deux téléchargements
   * complets. Ce n'est pas une reprise après échec, c'est une course.
   *
   * La déduplication par clé de projet fait qu'un seul téléchargement part et
   * que tous les appelants reçoivent son résultat.
   */
  async loadProjectStorageFiles() {
    const projectId = this.#projectId;

    if (!projectId) {
      return false;
    }

    const binding = this.#projectStorageBinding;
    const viewEpoch = this.#snapshotFileViewEpoch;

    return this.#projectStorageFilesInFlight.run(`${projectId}:${binding}:${viewEpoch}`, () =>
      this.#loadProjectStorageFilesUncoalesced(projectId, binding, viewEpoch),
    );
  }

  async #loadProjectStorageFilesUncoalesced(projectId: string, binding: number, viewEpoch: number) {
    const prefetched = takeInitialProjectArchive(projectId);

    /*
     * The speculative transport started before this store was ready. Any local
     * write already recorded may therefore postdate its snapshot. Protect those
     * writes too; ordinary later reloads retain their existing version boundary.
     */
    const savesBeforeRequest = new Map(prefetched ? [] : this.#projectStorageSaveVersions);
    const payload = await (prefetched ?? requestProjectArchive(projectId));

    if (
      this.#projectId !== projectId ||
      this.#projectStorageBinding !== binding ||
      this.#snapshotFileViewEpoch !== viewEpoch
    ) {
      return false;
    }

    const archiveBase64 = payload.archive?.base64;

    if (!archiveBase64) {
      return false;
    }

    (globalThis as any).__vibecoreStartupMark?.('archive-decode-start');

    const files = await this.#projectStorageFilesFromArchive(archiveBase64);
    (globalThis as any).__vibecoreStartupMark?.('archive-decode-ready');

    if (
      this.#projectId !== projectId ||
      this.#projectStorageBinding !== binding ||
      this.#snapshotFileViewEpoch !== viewEpoch
    ) {
      return false;
    }

    if (!files.length) {
      return false;
    }

    /*
     * Only saves completed during this request outrank its archive snapshot.
     * A later explicit reload must remain able to adopt another editor's update.
     */
    const concurrentSavedPaths = new Set(
      [...this.#projectStorageSaveVersions]
        .filter(([path, version]) => savesBeforeRequest.get(path) !== version)
        .map(([path]) => path),
    );

    this.#editorOrigins.clear();

    if (this.#runtime.mode === 'webcontainer' && Number.isSafeInteger(payload.manifestVersion)) {
      for (const file of files) {
        const fullPath = path.join(WORK_DIR, file.path);

        if (!file.isBinary && !concurrentSavedPaths.has(fullPath) && !this.unsavedFiles.get().has(fullPath)) {
          this.#editorOrigins.set(fullPath, {
            binding,
            version: payload.manifestVersion!,
            content: file.content,
            localContent: file.content,
            epoch: viewEpoch,
            path: file.path,
          });
        }
      }
    }

    const entry = files[0];
    this.#singleHtmlArchive =
      files.length === 1 &&
      entry.path === 'index.html' &&
      !entry.isBinary &&
      Number.isSafeInteger(payload.manifestVersion) &&
      !concurrentSavedPaths.size
        ? { projectId, binding, viewEpoch, version: payload.manifestVersion!, content: entry.content }
        : undefined;

    this.#filesStore.replaceWithProjectStorageFiles(files, concurrentSavedPaths);
    this.setDocuments(this.files.get());
    this.#runtimeFilesLoadedProjectId = projectId;
    this.#markFilesHydrated(projectId);
    this.#retryResolvedMissingImportFailures();

    return true;
  }

  /** Keep overlapping same-workspace restore and publication requests out of one another's way. */
  #acquireWorkspaceAction(kind: 'restore' | 'publish', projectId: string, workspaceId?: string) {
    if (
      [...this.#pendingWorkspaceActions].some(
        (pending) =>
          pending.projectId === projectId &&
          (!workspaceId || !pending.workspaceId || pending.workspaceId === workspaceId) &&
          (kind === 'restore' || pending.kind === 'restore'),
      )
    ) {
      return undefined;
    }

    /*
     * Track the request's target, not the current view. A remount must not
     * forget a restore still writing to the same workspace. A legacy unknown
     * workspace conflicts only within its project.
     */
    const action = { kind, projectId, workspaceId };
    this.#pendingWorkspaceActions.add(action);

    return () => {
      this.#pendingWorkspaceActions.delete(action);
    };
  }

  prepareSnapshotFileRefresh(projectId: string, expectedWorkspaceId?: string) {
    const hasEdits = () =>
      this.unsavedFiles.get().size > 0 || this.#pendingFileSaves.size > 0 || this.#filesStore.hasPendingSaves();

    if (projectId !== this.#projectId || hasEdits() || this.#snapshotRefreshScope?.()) {
      return undefined;
    }

    const releaseAction = this.#acquireWorkspaceAction('restore', projectId, expectedWorkspaceId?.trim());

    if (!releaseAction) {
      return undefined;
    }

    const inScope = this.captureRuntimeScope();
    this.#snapshotRefreshScope = inScope;

    const saves = new Map(this.#projectStorageSaveVersions);
    const deletedPaths = new Set(this.#filesStore.getDeletedPaths());
    const isCurrent = () => inScope() && this.#snapshotRefreshScope === inScope;

    const hasNewerChanges = () => {
      const currentDeletedPaths = this.#filesStore.getDeletedPaths();

      return (
        hasEdits() ||
        this.#projectStorageSaveVersions.size !== saves.size ||
        [...this.#projectStorageSaveVersions].some(([path, version]) => saves.get(path) !== version) ||
        currentDeletedPaths.some((path) => !deletedPaths.has(path))
      );
    };

    const refresh = async (archiveBase64?: string, restoredWorkspaceId?: string, runtimeSynced?: boolean) => {
      if (!isCurrent()) {
        return 'superseded' as const;
      }

      if (hasNewerChanges()) {
        return 'newer-edits' as const;
      }

      if (runtimeSynced === false && this.#runtime.mode === 'remote-kubernetes') {
        return 'runtime-pending' as const;
      }

      if (
        typeof archiveBase64 !== 'string' ||
        !archiveBase64 ||
        (expectedWorkspaceId && expectedWorkspaceId !== restoredWorkspaceId) ||
        (this.#runtime.mode === 'remote-kubernetes' && (!expectedWorkspaceId || runtimeSynced !== true))
      ) {
        return 'unavailable' as const;
      }

      this.#snapshotFileViewEpoch++;

      try {
        /*
         * Apply only the bytes returned by the acknowledged restore. An earlier
         * archive or a runtime tree listing is not a proof of these bytes.
         */
        takeInitialProjectArchive(projectId);

        const files = await this.#projectStorageFilesFromArchive(archiveBase64);

        if (!isCurrent()) {
          return 'superseded' as const;
        }

        if (hasNewerChanges()) {
          return 'newer-edits' as const;
        }

        // Invalidate ordinary tree/archive reads begun while restore was in flight.
        this.#filesStore.replaceWithProjectStorageFiles(files, undefined, { restoredSnapshot: true });
        this.setDocuments(this.files.get());
        this.#runtimeFilesLoadedProjectId = projectId;
        this.#markFilesHydrated(projectId);
        this.#snapshotFileViewEpoch++;

        if (expectedWorkspaceId && runtimeSynced === true) {
          workspaceEvents.emit('snapshot:restored', { projectId, workspaceId: expectedWorkspaceId });
        }

        return 'refreshed' as const;
      } catch {
        return isCurrent() ? ('unavailable' as const) : ('superseded' as const);
      }
    };

    return {
      refresh,
      release: () => {
        releaseAction();

        if (this.#snapshotRefreshScope === inScope) {
          this.#snapshotRefreshScope = undefined;
        }
      },
    };
  }

  /**
   * Flip the reactive `filesHydrated` flag once a load has settled for the given
   * project — but only if it's still the active project (a slow load that
   * resolves after the user switched projects must not mark the NEW project as
   * hydrated with the OLD project's data). The pending-prompt replay gate reads
   * this to know the empty→populated transition is complete.
   */
  #markFilesHydrated(projectId: string | undefined) {
    if (!projectId || this.#projectId !== projectId) {
      return;
    }

    if (!this.filesHydrated.get()) {
      this.filesHydrated.set(true);
    }
  }

  async #projectStorageFilesFromArchive(archiveBase64: string): Promise<ProjectStorageFile[]> {
    const zip = await JSZip.loadAsync(archiveBase64, { base64: true });
    const entries = Object.values(zip.files).filter((entry) => !entry.dir);
    const files = new Array<ProjectStorageFile>(entries.length);

    let nextIndex = 0;
    let failed = false;

    /*
     * JSZip yields to the browser scheduler while reading each entry. Serial
     * awaits multiplied those waits during IDE hydration: nine tiny files took
     * over one second while React rendered between reads. Overlap a bounded
     * number of streams, preserving archive order and limiting working buffers.
     * The caller still publishes files only after the complete archive succeeds.
     */
    const decodeNext = async () => {
      while (!failed) {
        const index = nextIndex++;

        if (index >= entries.length) {
          return;
        }

        const entry = entries[index];

        try {
          const bytes = await entry.async('uint8array');

          /*
           * Binary entries (image/font/etc.) retain their base64 representation:
           * FileTree copy/duplicate reads it back with base64ToUint8Array.
           */
          const decoded = decodeArchiveEntry(
            bytes,
            (input) => PROJECT_ARCHIVE_TEXT_DECODER.decode(input),
            uint8ArrayToBase64,
          );

          files[index] = { path: entry.name, content: decoded.content, isBinary: decoded.isBinary };
        } catch (error) {
          failed = true;
          throw error;
        }
      }
    };

    await Promise.all(Array.from({ length: Math.min(PROJECT_ARCHIVE_DECODE_CONCURRENCY, entries.length) }, decodeNext));

    return files;
  }

  refreshAllPreviews() {
    this.#previewsStore.refreshAllPreviews();
  }

  /*
   * The terminal endpoint has already stopped the pod. A second process
   * listing or kill would contact the missing agent and could provision it.
   */
  recordWorkspaceStop(projectId: string, id: string) {
    if (this.#projectId !== projectId) {
      return;
    }

    const session = this.workspaceStatus.get();

    if (session && session.id !== id) {
      return;
    }

    this.#previewRunEpoch++;
    this.#previewStarting = false;
    this.#previewCommandRunning = false;
    this.#previewStartPromise = undefined;
    this.previewStoppedByUser.set(true);
    this.#previewsStore.setObservationEnabled(false);

    const pending = this.#pendingStops.get(projectId);

    if (pending && (pending.workspaceId ?? pending.targets?.[0]?.workspaceId) === id) {
      this.#pendingStops.set(projectId, undefined);
    }

    this.previewServerState.set(
      this.hasPendingPreviewStop()
        ? { status: 'error', error: workbenchText('workbenchRuntime.preview.stopUnconfirmed') }
        : { status: 'idle' },
    );

    if (session) {
      this.workspaceStatus.set({ ...session, status: 'stopped' });
    }

    this.stoppedWorkspace.set({ projectId, id });

    try {
      sessionStorage.setItem('vibecore.workspace-stop:' + this.#workspaceStopKey, id);
    } catch {
      // Keep the in-memory stop.
    }
  }

  deferWorkspaceStart(resume: () => Promise<void>) {
    this.#workspaceResume = resume;

    return () => {
      if (this.#workspaceResume === resume) {
        this.#workspaceResume = undefined;
      }
    };
  }

  #pendingResume?: { stop: object; promise: Promise<void> };

  async resumeStoppedWorkspace(projectId: string, restarted = false) {
    const stop = this.stoppedWorkspace.get();

    if (!stop || stop.projectId !== projectId || this.#projectId !== projectId) {
      return;
    }

    if (this.#pendingResume?.stop === stop) {
      await this.#pendingResume.promise;
      return;
    }

    const promise = this.#resumeWorkspace(restarted);
    this.#pendingResume = { stop, promise };

    try {
      await promise;
    } finally {
      if (this.#pendingResume?.promise === promise) {
        this.#pendingResume = undefined;
      }
    }
  }

  async #resumeWorkspace(restarted: boolean) {
    const stop = this.stoppedWorkspace.get()!;

    const current = this.captureRuntimeScope();

    if (this.#workspaceResume) {
      await this.#workspaceResume();
    } else if (!restarted) {
      const session = await this.#runtime.startWorkspace({ id: stop.id });

      if (session.id !== stop.id || session.status === 'stopped' || session.status === 'error') {
        throw new Error(workbenchText('workbenchRuntime.preview.workspaceReprovisionFailed'));
      }

      if (current() && this.stoppedWorkspace.get() === stop) {
        this.workspaceStatus.set(session);
      }
    }

    if (!current() || this.stoppedWorkspace.get() !== stop) {
      return;
    }

    if (this.workspaceError.get() && this.#workspaceResume) {
      throw new Error(this.workspaceError.get());
    }

    const previous = this.workspaceStatus.get();

    if (restarted && previous?.id === stop.id && previous.status === 'stopped') {
      this.workspaceStatus.set({ ...previous, status: 'starting' });
    }

    this.#workspaceResume = undefined;
    this.stoppedWorkspace.set(undefined);

    try {
      sessionStorage.removeItem('vibecore.workspace-stop:' + this.#workspaceStopKey);
    } catch {
      // Session storage can be disabled.
    }
    this.#setPreviewStoppedByUser(false);
  }

  async refreshRuntimePorts() {
    if (this.previewStoppedByUser.get()) {
      return;
    }

    const epoch = this.#previewRunEpoch;
    await this.#previewsStore.refreshPorts();

    if (epoch !== this.#previewRunEpoch || this.previewStoppedByUser.get()) {
      return;
    }

    /*
     * BUG-UX-DEV-BLOCKED-STUCK: a latched `error` state (transient "stream
     * closed" on reopen, a dead first launch…) must RESOLVE the moment a port is
     * really up. `serving === true` (HTTP answers + live process, server-side
     * probe) counts even while the aggregate `ready` is still vetoed by a
     * lagging manager status / stale client beacon — otherwise the status bar
     * sat on "Dev: blocked" over a serving app.
     */
    if (previewServerLooksRunning(this.previews.get())) {
      const current = this.previewServerState.get();
      this.previewServerState.set({ status: 'running', command: current.command });
    }
  }

  #setPreviewStoppedByUser(stopped: boolean) {
    const projectId = this.#previewIntentProject;

    if (projectId) {
      if (stopped) {
        this.#stoppedPreviewProjects.add(projectId);
      } else {
        this.#stoppedPreviewProjects.delete(projectId);
      }

      try {
        const key = `vibecore.preview-stopped:${projectId}`;

        if (stopped) {
          sessionStorage.setItem(key, '1');
        } else {
          sessionStorage.removeItem(key);
        }
      } catch {
        /* Keep the in-memory intent if browser storage is denied. */
      }
    }

    this.previewStoppedByUser.set(stopped);
    this.#previewsStore.setObservationEnabled(!stopped);
  }

  #assertPreviewRunCurrent(epoch: number) {
    if (epoch !== this.#previewRunEpoch || this.previewStoppedByUser.get()) {
      throw new PreviewStartCancelled();
    }
  }

  async startPreviewServer(options: PreviewStartOptions = {}) {
    // Never queue a Run behind an uncertain Stop. Confirmation requires a fresh gesture.
    if (this.hasPendingPreviewStop()) {
      return workbenchText('workbenchRuntime.preview.stopUnconfirmed');
    }

    if (options.intent === 'user') {
      if (this.#workspaceResume && !this.stoppedWorkspace.get()) {
        const current = this.captureRuntimeScope();
        const resume = this.#workspaceResume;

        if (this.#resumingPreview === resume) {
          return workbenchText('workbenchRuntime.preview.starting');
        }

        this.#resumingPreview = resume;

        try {
          await resume();
        } finally {
          if (this.#resumingPreview === resume) {
            this.#resumingPreview = undefined;
          }
        }

        if (
          !current() ||
          resume !== this.#workspaceResume ||
          this.hasPendingPreviewStop() ||
          this.workspaceError.get()
        ) {
          return workbenchText('workbenchRuntime.preview.stoppedByUser');
        }

        this.#workspaceResume = undefined;
      }

      if (this.#projectId && this.stoppedWorkspace.get()?.projectId === this.#projectId) {
        const current = this.captureRuntimeScope();
        await this.resumeStoppedWorkspace(this.#projectId);

        if (!current() || this.stoppedWorkspace.get()) {
          return workbenchText('workbenchRuntime.preview.stoppedByUser');
        }
      }

      this.#setPreviewStoppedByUser(false);
    }

    if (this.previewStoppedByUser.get()) {
      return workbenchText('workbenchRuntime.preview.stoppedByUser');
    }

    const forceRestart = options.forceRestart ?? false;

    if (!forceRestart && this.#previewStartPromise) {
      return this.#previewStartPromise;
    }

    if (!forceRestart && this.#previewStarting) {
      return workbenchText('workbenchRuntime.preview.starting');
    }

    let epoch = this.#previewRunEpoch;
    this.#previewStarting = true;

    try {
      if (this.#previewStopPromise) {
        await this.#previewStopPromise;
      }

      this.#assertPreviewRunCurrent(epoch);
      epoch = ++this.#previewRunEpoch;

      return await this.#runStartPreviewServer(options, epoch);
    } catch (error) {
      if (error instanceof PreviewStartCancelled) {
        return workbenchText('workbenchRuntime.preview.stoppedByUser');
      }

      if (epoch === this.#previewRunEpoch) {
        this.previewServerState.set({ status: 'error', error: error instanceof Error ? error.message : String(error) });
      }

      throw error;
    } finally {
      if (epoch === this.#previewRunEpoch) {
        this.#previewStarting = false;
      }
    }
  }

  async #runStartPreviewServer(options: PreviewStartOptions, epoch: number) {
    const forceInstall = options.forceInstall ?? false;
    const forceRestart = options.forceRestart ?? false;
    const previousPreviewState = this.previewServerState.get();

    if (
      previousPreviewState.status !== 'starting' &&
      previousPreviewState.status !== 'running' &&
      previousPreviewState.status !== 'static'
    ) {
      this.previewServerState.set({
        status: 'starting',
        command: previousPreviewState.command ?? workbenchText('workbenchRuntime.preview.detecting'),
      });
    }

    /*
     * BUG-IDE-PANEL-RECLICK-REPROVISION-001 — reattach fast-path evaluated
     * BEFORE any recovery. A redundant, NON-forced start against an
     * already-serving preview (re-clicking the active Webview tab, a panel
     * re-activation, a stray auto-kick) must be a strict no-op: no
     * #ensureWorkspaceProvisioned (a stale stopped/error status in the store
     * would replace the LIVE pod), no manifest sync, no install and no
     * stopPreviewServer (which killed the healthy dev command mid-stream).
     * Live repro (24/08, desktop prod): re-clicking the active Webview tab
     * reprovisioned the workspace, collapsed the file tree from 12 to 1 file
     * and killed the running preview command ("Command stream closed before
     * completion / exited with code 1"). The ports snapshot is refreshed first
     * so the decision sees reality, and a genuinely dead pod fails the
     * ready/deps probes and falls through to the recovery path below.
     */
    if (!forceInstall && !forceRestart) {
      await this.refreshRuntimePorts().catch(() => undefined);
      this.#assertPreviewRunCurrent(epoch);

      if (this.#previewStartPromise) {
        return this.#previewStartPromise;
      }

      if (await this.#canShortCircuitToExistingPreview()) {
        this.#assertPreviewRunCurrent(epoch);
        this.previewServerState.set({ status: 'running' });
        this.appendWorkspaceLog(workbenchText('workbenchRuntime.preview.reattached'));

        return workbenchText('workbenchRuntime.preview.reattachedResult');
      }
    }

    /*
     * Recover a reaped workspace before doing anything else. The Run / Reinstall
     * buttons issue dev-server commands at the EXISTING workspace pod; once the
     * manager has reconciled the pod away (status stopped/error) those commands
     * just fail again. Reprovision the pod first so the recovery buttons actually
     * revive a dead workspace, not only a stopped dev process.
     */
    this.#assertPreviewRunCurrent(epoch);
    await this.#ensureWorkspaceProvisioned();
    this.#assertPreviewRunCurrent(epoch);

    await this.refreshRuntimePorts().catch(() => undefined);
    this.#assertPreviewRunCurrent(epoch);

    if (!forceRestart && this.#previewStartPromise) {
      return this.#previewStartPromise;
    }

    if (this.#canUseStaticHtmlPreview()) {
      const staticPreview = workbenchText('workbenchRuntime.preview.staticCommand');
      this.previewServerState.set({ status: 'static', command: staticPreview });
      this.appendWorkspaceLog(workbenchText('workbenchRuntime.preview.staticReady'));

      return staticPreview;
    }

    if (!this.#findPackageJsonEntry()) {
      await this.loadRuntimeFiles('.').catch(() => {
        this.appendWorkspaceLog(workbenchText('workbenchRuntime.preview.reloadFailed'));
      });
    }

    /*
     * Reattach fast-path (reopen of a still-running workspace). If the pod is
     * already serving a genuinely-ready port with its dependencies installed,
     * adopt that dev server AS-IS instead of cold-rebuilding it: skip the
     * manifest sync / install / dev-server relaunch below, which would needlessly
     * stop and restart an app that is already up (the "from-scratch rebuild on
     * reopen" the resume path exists to avoid). A manual Reinstall (forceInstall)
     * or a manual Run (forceRestart) always bypasses this — the user asked to
     * relaunch, and adopting a "detected-ready" port that is actually a DYING
     * untracked PTY dev server (bound 5173 then crashing) is exactly how Run
     * became a no-op that reattaches to a corpse. Evaluating it BEFORE the manifest
     * sync is what prevents a spurious dependenciesChanged from tearing down a live
     * server on a NON-forced (auto) start.
     */
    if (!forceInstall && !forceRestart && (await this.#canShortCircuitToExistingPreview())) {
      this.#assertPreviewRunCurrent(epoch);
      this.previewServerState.set({ status: 'running' });
      this.appendWorkspaceLog(workbenchText('workbenchRuntime.preview.reattached'));

      return workbenchText('workbenchRuntime.preview.reattachedResult');
    }

    this.#assertPreviewRunCurrent(epoch);

    let dependenciesChanged = false;

    dependenciesChanged = await this.#syncPreviewManifestFromRuntime().catch(() => {
      this.appendWorkspaceLog(workbenchText('workbenchRuntime.preview.dependencySyncSkipped'));

      return false;
    });

    this.#assertPreviewRunCurrent(epoch);

    const shouldInstall = dependenciesChanged || forceInstall;

    if (shouldInstall || this.#findPackageJsonEntry()) {
      await this.loadRuntimeFiles('.').catch(() => undefined);
      this.#assertPreviewRunCurrent(epoch);
    }

    /*
     * Let Project Doctor repair live sources first. An archive-visible manifest
     * is not proof that the execution workspace contains it. Check before stop.
     */
    await this.#requireMaterializedPreviewManifest();
    this.#assertPreviewRunCurrent(epoch);

    if (shouldInstall || forceRestart) {
      /*
       * A forced restart always tears down first, so the relaunch below reaches
       * streamCommand — where the agent's conflict-heal frees port 5173 from ANY
       * holder (including the untracked jsh-PTY dev server that stopPreviewServer's
       * tracked-only kill cannot reap) before binding a fresh, tracked dev server.
       */
      await this.#stopPreviewProcesses(epoch);
      this.#assertPreviewRunCurrent(epoch);
    } else if (await this.#canShortCircuitToExistingPreview()) {
      this.#assertPreviewRunCurrent(epoch);
      this.previewServerState.set({ status: 'running' });

      return workbenchText('workbenchRuntime.preview.existingResult');
    }

    this.#assertPreviewRunCurrent(epoch);

    let command: PreviewCommand;

    const previewNeedsManifest = Boolean(this.#findPackageJsonEntry());

    try {
      command = await this.#detectPreviewCommand(shouldInstall);
      this.#assertPreviewRunCurrent(epoch);
    } catch (error) {
      this.#assertPreviewRunCurrent(epoch);

      const message = error instanceof Error ? error.message : String(error);
      this.previewServerState.set({
        status: 'error',
        command: previousPreviewState.command ?? workbenchText('workbenchRuntime.preview.detecting'),
        error: message,
      });
      this.appendWorkspaceLog(message);

      throw error;
    }

    /*
     * Bulletproof install guarantee. Whatever command detection chose (including
     * a bare `npx vite`, or a path that ran before package.json content was
     * hydrated), a project with runtime dependencies whose node_modules is still
     * missing MUST install first — otherwise vite serves with the app's imports
     * (react, etc.) unresolved and the preview 404s/blanks. Prepend the install
     * setup command if it isn't already there. Best-effort: a runtime probe
     * failure leaves the detected command untouched.
     */
    try {
      const pkgEntry = this.#findPackageJsonEntry(command);

      if (pkgEntry && pkgEntry[1]?.type === 'file' && ['npm', 'npx'].includes(command.command)) {
        let pkg: PreviewPackageManifest = {};

        if (pkgEntry[1].content) {
          try {
            pkg = JSON.parse(pkgEntry[1].content) as PreviewPackageManifest;
          } catch {
            pkg = {};
          }
        }

        // npm scripts resolve their tools from the project's installed dependencies.
        const hasRuntimeDeps = Object.keys({ ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) }).some(
          (dep) => command.command === 'npm' || (dep !== 'vite' && dep !== 'typescript'),
        );

        /*
         * FAIL CLOSED: if the "are dependencies installed?" probe itself fails (the
         * runtime is transiently unreachable — a 502 during provisioning, the exact
         * window this bulletproof guard exists for), assume NOT installed and run the
         * install. The old `.catch(() => true)` did the opposite — a probe failure was
         * read as "installed", the install was SKIPPED, and `npm run dev` then died
         * with `vite: command not found` (exit 127) against an empty node_modules,
         * leaving no process and a 502 preview. An extra install is idempotent and
         * cheap; skipping a needed one is a dead preview.
         */
        const installed = await this.#packageDirectoryHasInstalledPreviewDependencies(pkgEntry[0], pkg).catch(
          () => false,
        );

        const alreadyInstalling = (command.setupCommands ?? []).some((c) => /install/i.test(c.label));

        if (hasRuntimeDeps && !installed && !alreadyInstalling) {
          const installCmd = this.#installCommandForPackage(pkgEntry[0], {
            packageManager: (pkg as { packageManager?: string }).packageManager,
          });
          command = { ...command, setupCommands: [installCmd, ...(command.setupCommands ?? [])] };
          this.appendWorkspaceLog(
            workbenchText('workbenchRuntime.preview.dependenciesMissing', {
              installCommand: installCmd.label,
              previewCommand: command.label,
            }),
          );
        }
      }
    } catch {
      // best-effort guarantee; fall through with the detected command as-is
    }

    this.#assertPreviewRunCurrent(epoch);
    await this.#requireMaterializedPreviewManifest(command, previewNeedsManifest);
    this.#assertPreviewRunCurrent(epoch);
    this.toggleTerminal(true);

    this.#previewStartPromise = Promise.resolve(command.label);
    this.#previewCommandRunning = true;
    this.previewServerState.set({ status: 'starting', command: command.label });

    void (async () => {
      try {
        for (const setupCommand of command.setupCommands ?? []) {
          this.#assertPreviewRunCurrent(epoch);

          const directory = setupCommand.cwd
            ? workbenchText('workbenchRuntime.preview.directory', { directory: setupCommand.cwd })
            : '';
          this.appendWorkspaceLog(
            workbenchText('workbenchRuntime.preview.preparing', { command: setupCommand.label, directory }),
          );

          const setupExitCode = await this.#runSetupCommandWithRetry(setupCommand, epoch);
          this.#assertPreviewRunCurrent(epoch);

          if (setupExitCode !== 0) {
            this.previewServerState.set({
              status: 'error',
              command: command.label,
              error: workbenchText('workbenchRuntime.preview.setupFailed', {
                command: setupCommand.label,
                exitCode: setupExitCode,
              }),
            });

            return;
          }
        }

        this.#assertPreviewRunCurrent(epoch);

        const directory = command.cwd
          ? workbenchText('workbenchRuntime.preview.directory', { directory: command.cwd })
          : '';
        this.appendWorkspaceLog(
          workbenchText('workbenchRuntime.preview.startCommand', { command: command.label, directory }),
        );

        this.#previewStreamEpoch = epoch;

        const devExitCode = await this.#streamWorkspaceCommand(command, {
          exitMessage: workbenchText('workbenchRuntime.preview.commandExited'),
          refreshPortsOnOutput: true,
          lifecycle: 'preview-service',
          onEvent: options.onDevCommandEvent,
          epoch,
        });

        /*
         * FAIL CLOSED, honestly. A long-lived dev server does not exit; if
         * streamCommand RETURNED a non-zero code the dev command DIED (most often
         * exit 127 `vite: command not found` against an empty node_modules, or a
         * config crash) — the app is NOT running. Surface a clear error instead of
         * letting the finally below optimistically report `running`/`idle` off a
         * lingering/phantom port. This is the "workspace RUNNING + 0 processes + 502
         * but status says Running on Port 5173" lie the P0 hinged on.
         */
        this.#assertPreviewRunCurrent(epoch);

        if (devExitCode !== 0) {
          this.previewServerState.set({
            status: 'error',
            command: command.label,
            error:
              devExitCode === 127 && ['npm', 'npx'].includes(command.command)
                ? workbenchText('workbenchRuntime.preview.devMissingDependencies', { command: command.label })
                : workbenchText('workbenchRuntime.preview.devExited', {
                    command: command.label,
                    exitCode: devExitCode,
                  }),
          });
        }
      } catch (error) {
        if (epoch !== this.#previewRunEpoch || this.previewStoppedByUser.get()) {
          return;
        }

        /*
         * On garde le message RÉEL de l'erreur (et non un libellé générique) :
         * c'est le seul indice exploitable quand le démarrage casse pour une
         * raison inattendue.
         */
        const message = error instanceof Error ? error.message : String(error);
        this.previewServerState.set({ status: 'error', command: command.label, error: message });
        this.appendWorkspaceLog(message);
      } finally {
        if (epoch === this.#previewRunEpoch) {
          this.#previewStartPromise = undefined;
          this.#previewCommandRunning = false;

          if (this.previewServerState.get().status !== 'error') {
            this.previewServerState.set({
              status: previewServerLooksRunning(this.previews.get()) ? 'running' : 'idle',
              command: command.label,
            });
          }
        }
      }
    })();

    [500, 1000, 2000, 3500, 5500, 8000].forEach((delay) => {
      window.setTimeout(() => {
        if (epoch === this.#previewRunEpoch) {
          void this.refreshRuntimePorts().catch(() => undefined);
        }
      }, delay);
    });

    return command.label;
  }

  /*
   * Whether #runStartPreviewServer may skip the install/launch and report the
   * already-running dev server. A port that was merely DETECTED (ready can be
   * undefined, i.e. `!== false`) against an empty/incomplete node_modules must
   * NOT suppress a needed install — that strands the iframe on a blank/500 app.
   * Require a genuinely-ready port AND installed dependencies for the chosen
   * package dir.
   */
  async #canShortCircuitToExistingPreview() {
    const pkgEntry = this.#findPackageJsonEntry();

    /*
     * No package.json → nothing to install; trust a detected port (static/other
     * project shapes), preserving the prior behaviour for those.
     */
    if (!pkgEntry || pkgEntry[1]?.type !== 'file') {
      return previewServerLooksRunning(this.previews.get());
    }

    let pkg: PreviewPackageManifest = {};

    if (pkgEntry[1].content) {
      try {
        pkg = JSON.parse(pkgEntry[1].content) as PreviewPackageManifest;
      } catch {
        pkg = {};
      }
    }

    const dependenciesInstalled = await this.#packageDirectoryHasInstalledPreviewDependencies(pkgEntry[0], pkg).catch(
      () => false,
    );

    return shouldUseExistingPreviewServer(this.previews.get(), dependenciesInstalled);
  }

  /*
   * If the workspace pod has been stopped/reaped, reprovision it via the runtime
   * adapter before issuing preview commands. No-op when the workspace is healthy
   * or its status is unknown (webcontainer mode reports no session). Best-effort:
   * a failure is logged and surfaced via workspaceStatus, but does not throw — the
   * downstream command attempt will produce the actionable error.
   */
  async #ensureWorkspaceProvisioned() {
    if (!workspaceNeedsReprovision(this.workspaceStatus.get())) {
      return;
    }

    if (typeof this.#runtime.startWorkspace !== 'function') {
      return;
    }

    this.appendWorkspaceLog(workbenchText('workbenchRuntime.preview.workspaceReprovisioning'));

    try {
      const session = await withRuntimeRetry(() => this.#runtime.startWorkspace());
      this.workspaceStatus.set(session);
    } catch {
      this.appendWorkspaceLog(workbenchText('workbenchRuntime.preview.workspaceReprovisionFailed'));
    }
  }

  isPreviewServerStarting() {
    return Boolean(this.#previewStartPromise) || this.#previewCommandRunning;
  }

  async stopPreviewServer(options: { raison?: RaisonArretPreview; isCurrent?: () => boolean } = {}) {
    const isCurrent = options.isCurrent ?? (() => true);

    if (!isCurrent()) {
      return 0;
    }

    if (!doitArreterLePreview(options.raison)) {
      console.info(JSON.stringify({ event: 'preview.arret.refuse', raison: options.raison ?? 'inconnue' }));
      return 0;
    }

    console.info(JSON.stringify({ event: 'preview.arret.demande', raison: options.raison ?? 'historique' }));

    const project = this.#previewIntentProject ?? '';
    const pending = this.#pendingStops.get(project);
    const user = options.raison === 'utilisateur';

    if (pending && !user) {
      return 0;
    }

    if (pending && this.#previewStopPromise) {
      return this.#previewStopPromise;
    }

    if (pending && (pending.workspaceId !== this.#previewWorkspace || pending.mode !== this.#runtime.mode)) {
      throw new Error(workbenchText('workbenchRuntime.preview.stopScopeMismatch'));
    }

    const intent: PendingPreviewStop | undefined = user
      ? (pending ?? {
          workspaceId: this.#previewWorkspace,
          mode: this.#runtime.mode,
          requiresTarget:
            this.previewServerState.get().status === 'running' ||
            (this.#previewStreamEpoch === this.#previewRunEpoch && Boolean(this.#runtime.stopPreviewProcess)),
        })
      : undefined;

    if (intent) {
      this.#pendingStops.set(project, intent);
      this.#setPreviewStoppedByUser(true);
    }

    const epoch = ++this.#previewRunEpoch;
    this.#previewStarting = false;
    this.#previewStartPromise = undefined;
    this.#previewCommandRunning = false;
    this.previewServerState.set({ status: 'stopping', command: this.previewServerState.get().command });

    const stopping = this.#stopPreviewProcesses(epoch, options.raison ?? 'historique', isCurrent, intent);
    this.#previewStopPromise = stopping;

    try {
      const count = await stopping;

      if (isCurrent() && epoch === this.#previewRunEpoch) {
        if (intent) {
          this.#pendingStops.set(project, undefined);
        }

        this.previewServerState.set({ status: 'idle' });
      }

      return count;
    } catch (error) {
      if (isCurrent() && epoch === this.#previewRunEpoch) {
        this.previewServerState.set({ status: 'error', error: error instanceof Error ? error.message : String(error) });
      }

      throw error;
    } finally {
      if (this.#previewStopPromise === stopping) {
        this.#previewStopPromise = undefined;
      }
    }
  }

  async #stopPreviewProcesses(
    epoch: number,
    raison = 'redemarrage',
    isCurrent = () => true,
    intent?: PendingPreviewStop,
  ) {
    const runtime = this.#runtime;
    const project = this.#previewIntentProject ?? '';

    const processes =
      intent?.targets && runtime.stopPreviewProcess
        ? []
        : await runtime.listProcesses(intent ? { forPreviewStop: true } : undefined);

    if (!isCurrent() || epoch !== this.#previewRunEpoch) {
      return 0;
    }

    const candidates = processes.filter((process) => {
      if (intent && runtime.mode === 'webcontainer' && process.workspaceId !== (intent.workspaceId ?? project)) {
        return false;
      }

      const command = [process.command, ...(process.args ?? [])].join(' ').toLowerCase();

      return (
        process.status === 'running' &&
        (Boolean(intent && process.previewInstance) ||
          command.includes('vite') ||
          command.includes('npm run dev') ||
          command.includes('npm run start') ||
          command.includes('next dev'))
      );
    });

    if (intent && !intent.targets) {
      if (!candidates.length && intent.requiresTarget) {
        throw new Error(workbenchText('workbenchRuntime.preview.stopUnconfirmed'));
      }

      const targets = candidates.map(({ id, startedAt, previewInstance, workspaceId }) => ({
        id,
        startedAt,
        previewInstance,
        workspaceId,
      }));

      // Preserve the original selection even if binding fails. Never rediscover replacements on retry.
      const bound = runtime.bindPreviewStopTargets?.(intent.workspaceId ?? project, candidates);
      intent.targets = bound?.length === targets.length ? bound : targets;
      this.#pendingStops.set(project, intent);
    }

    if (
      intent &&
      runtime.bindPreviewStopTargets &&
      intent.targets?.some(
        (target) => !target.previewInstance || target.workspaceId !== (intent.workspaceId ?? project),
      )
    ) {
      throw new Error(workbenchText('workbenchRuntime.preview.stopScopeMismatch'));
    }

    const previewProcesses = intent?.targets ?? candidates;

    let failure: unknown;

    for (const process of previewProcesses) {
      if (!isCurrent() || epoch !== this.#previewRunEpoch) {
        return 0;
      }

      /*
       * CHAQUE MISE A MORT SE NOMME. On a passe une soiree a ignorer QUI tuait
       * le serveur parce qu'aucun des huit chemins ne le disait. Chaine
       * litterale + identifiant + raison : le prochain deces se lit d'un coup.
       */
      console.info(
        JSON.stringify({
          event: 'preview.mort.stopPreviewServer',
          processId: process.id,
          commande: candidates.find((candidate) => candidate.id === process.id)?.command.slice(0, 80),
          raison,
        }),
      );

      try {
        if (intent && runtime.stopPreviewProcess) {
          if (!(await runtime.stopPreviewProcess(process))) {
            throw new Error(workbenchText('workbenchRuntime.preview.stopUnconfirmed'));
          }
        } else {
          if (
            intent &&
            !candidates.some((candidate) => candidate.id === process.id && candidate.startedAt === process.startedAt)
          ) {
            throw new Error(workbenchText('workbenchRuntime.preview.stopScopeMismatch'));
          }

          await runtime.killProcess(process.id);

          if (
            intent &&
            (await runtime.listProcesses()).some(
              (candidate) => candidate.id === process.id && candidate.status === 'running',
            )
          ) {
            throw new Error(workbenchText('workbenchRuntime.preview.stopUnconfirmed'));
          }
        }

        if (intent && isCurrent() && epoch === this.#previewRunEpoch) {
          intent.targets = intent.targets?.filter((target) => target.id !== process.id);
          this.#pendingStops.set(project, intent);
        }
      } catch (error) {
        failure ??= error;

        if (isCurrent() && epoch === this.#previewRunEpoch) {
          this.appendWorkspaceLog(error instanceof Error ? error.message : String(error));
        }
      }
    }

    if (failure) {
      throw failure;
    }

    if (isCurrent() && epoch === this.#previewRunEpoch) {
      await this.refreshRuntimePorts().catch(() => undefined);
    }

    return previewProcesses.length;
  }

  async restartPreviewServer(options: Pick<PreviewStartOptions, 'intent' | 'onDevCommandEvent'> = {}) {
    return this.startPreviewServer({ forceRestart: true, ...options });
  }

  async reinstallDependencies(options: Pick<PreviewStartOptions, 'intent'> = {}) {
    return this.startPreviewServer({ forceInstall: true, forceRestart: true, ...options });
  }

  async #runSetupCommandWithRetry(setupCommand: PreviewCommand, epoch: number): Promise<number> {
    let exitCode = 0;

    for (let attempt = 1; attempt <= PREVIEW_SETUP_RETRY_ATTEMPTS; attempt++) {
      this.#assertPreviewRunCurrent(epoch);

      const tailStart = this.#currentWorkspaceLogLength();

      let exitObserved = false;

      exitCode = await this.#streamWorkspaceCommand(setupCommand, {
        exitMessage: workbenchText('workbenchRuntime.preview.setupExited'),
        epoch,
        onEvent(event) {
          if (event.type === 'exit' && Number.isInteger(event.exitCode)) {
            exitObserved = true;
          }
        },
      });

      this.#assertPreviewRunCurrent(epoch);

      if (!exitObserved) {
        throw new Error(workbenchText('workbenchRuntime.preview.streamInterrupted'));
      }

      if (exitCode === 0) {
        return 0;
      }

      const isLastAttempt = attempt >= PREVIEW_SETUP_RETRY_ATTEMPTS;
      const transient = isTransientCommandFailure(this.#workspaceLogTailSince(tailStart));

      if (isLastAttempt || !transient) {
        return exitCode;
      }

      const delayMs = PREVIEW_SETUP_RETRY_BASE_DELAY_MS * 2 ** (attempt - 1);
      this.appendWorkspaceLog(
        workbenchText('workbenchRuntime.preview.transientRetry', {
          command: setupCommand.label,
          exitCode,
          seconds: Math.round(delayMs / 1000),
          attempt: attempt + 1,
          maxAttempts: PREVIEW_SETUP_RETRY_ATTEMPTS,
        }),
      );
      await new Promise<void>((resolve) => {
        setTimeout(resolve, delayMs);
      });
    }

    return exitCode;
  }

  #currentWorkspaceLogLength() {
    this.flushWorkspaceLogs();

    return this.workspaceLogs.get().length;
  }

  #workspaceLogTailSince(startLength: number) {
    this.flushWorkspaceLogs();

    return this.workspaceLogs.get().slice(Math.max(0, startLength));
  }

  async #streamWorkspaceCommand(
    command: CommandRequest & { label: string },
    options: {
      exitMessage: string;
      onEvent?: (event: CommandEvent, command: string) => void;
      refreshPortsOnOutput?: boolean;
      lifecycle?: CommandRequest['lifecycle'];
      epoch?: number;
    },
  ) {
    let exitCode = 0;

    /*
     * Throttle port refreshes. A dev server emits hundreds of output lines while
     * installing/building; refreshing ports (a GET /ports round-trip) on EVERY
     * line previously produced a request storm — and when the workspace agent is
     * transiently unreachable (502/abort), each line fired another doomed request
     * (observed: hundreds of aborted /ports calls flooding the API). Cap to at
     * most one refresh per 1.5s with a trailing refresh, and never block the
     * output stream on the network call (no await).
     */
    const PORT_REFRESH_THROTTLE_MS = 1500;

    let lastPortRefresh = 0;
    let trailingPortRefresh: ReturnType<typeof setTimeout> | undefined;

    const refreshPortsThrottled = () => {
      const now = Date.now();
      const since = now - lastPortRefresh;

      if (since >= PORT_REFRESH_THROTTLE_MS) {
        lastPortRefresh = now;
        void this.refreshRuntimePorts().catch(() => undefined);
      } else if (!trailingPortRefresh) {
        trailingPortRefresh = setTimeout(() => {
          trailingPortRefresh = undefined;

          if (options.epoch !== undefined && options.epoch !== this.#previewRunEpoch) {
            return;
          }

          lastPortRefresh = Date.now();
          void this.refreshRuntimePorts().catch(() => undefined);
        }, PORT_REFRESH_THROTTLE_MS - since);
      }
    };

    try {
      for await (const event of this.#runtime.streamCommand({
        command: command.command,
        args: command.args,
        cwd: command.cwd,
        env: command.env,
        ...(options.lifecycle ? { lifecycle: options.lifecycle } : {}),
      })) {
        if (options.epoch !== undefined) {
          this.#assertPreviewRunCurrent(options.epoch);
        }

        options.onEvent?.(event, command.label);
        this.appendWorkspaceLog(event);

        if (options.refreshPortsOnOutput && (event.type === 'stdout' || event.type === 'stderr')) {
          refreshPortsThrottled();
        }

        /*
         * Fold each event into the exit code. An `error` event (the adapter's
         * synthetic "stream closed before completion" for an interrupted command —
         * npm install killed by a pod restart / LB idle-kill / network drop) folds
         * to a non-zero code so the caller doesn't treat a half-finished install as
         * success and launch the preview against a broken node_modules.
         */
        exitCode = foldCommandExitCode(exitCode, event);

        if (event.type === 'exit' && exitCode !== 0) {
          this.appendWorkspaceLog(`${options.exitMessage} ${exitCode}`);
        }

        if (event.type === 'error') {
          this.appendWorkspaceLog(
            `${options.exitMessage} ${exitCode} (${event.error?.message ?? workbenchText('workbenchRuntime.preview.streamInterrupted')})`,
          );
        }
      }
    } finally {
      if (trailingPortRefresh) {
        clearTimeout(trailingPortRefresh);
      }

      /*
       * Always do one final refresh so a port opened by the last output line
       * (or after the stream ends) is still detected despite the throttle.
       */
      if (options.refreshPortsOnOutput && (options.epoch === undefined || options.epoch === this.#previewRunEpoch)) {
        void this.refreshRuntimePorts().catch(() => undefined);
      }
    }

    return exitCode;
  }

  async #requireMaterializedPreviewManifest(command?: PreviewCommand, required?: boolean) {
    const entry = this.#findPackageJsonEntry();

    // Keep static / genuinely manifest-free preview paths unchanged.
    if (!(required ?? Boolean(entry))) {
      return;
    }

    const cwd = command ? command.cwd : entry ? this.#runtimeCwdForPackageJson(entry[0]) : undefined;
    const path = cwd ? `${cwd}/package.json` : 'package.json';

    await requireMaterializedPreviewManifest(
      () => this.#runtime.readFile(path),
      workbenchText('workbenchRuntime.preview.manifestNotMaterialized', { file: path }),
    );
  }

  async #detectPreviewCommand(forceInstall: boolean): Promise<PreviewCommand> {
    const rootHas = (path: string) => this.#packageDirectoryHasFile('package.json', path);
    const explicit = rootHas('Procfile');

    const unknownWebCommandMessage = () =>
      workbenchText('workbenchRuntime.preview.unknownWebCommand', {
        example: rootHas('main.py') && !rootHas('app.py') ? 'web: python3 main.py' : 'web: python3 app.py',
      });

    let packageJsonEntry = this.#findPackageJsonEntry();

    if (explicit || !packageJsonEntry) {
      const procfile = explicit ? ((await this.#runtime.readFile('Procfile')).content ?? '') : undefined;
      const native = importedWebCommand(rootHas, procfile);

      if (native) {
        return { ...native, label: native.label ?? [native.command, ...native.args].join(' ') };
      }

      if (!explicit && this.#findIndexHtmlEntry() && !['go.mod', 'Cargo.toml', 'app.py', 'main.py'].some(rootHas)) {
        return {
          command: 'npx',
          args: ['--offline', 'vite', '--host', '0.0.0.0'],
          label: workbenchText('workbenchRuntime.command.npxVite'),
        };
      }

      throw new Error(unknownWebCommandMessage());
    }

    // A lazy tree entry must be read before choosing the project's script.
    if (packageJsonEntry && packageJsonEntry[1]?.type === 'file' && !packageJsonEntry[1].content) {
      const cwd = this.#runtimeCwdForPackageJson(packageJsonEntry[0]);
      const relPath = cwd ? `${cwd}/package.json` : 'package.json';

      const content = await this.#runtime
        .readFile(relPath)
        .then((result) => result.content)
        .catch(() => undefined);

      if (content) {
        packageJsonEntry = [packageJsonEntry[0], { ...packageJsonEntry[1], content } as (typeof packageJsonEntry)[1]];
      }
    }

    const file = packageJsonEntry[1];

    let pkg: PreviewPackageManifest & { scripts?: Record<string, string>; packageManager?: string };

    try {
      pkg = JSON.parse(file?.type === 'file' ? (file.content ?? '') : '');
    } catch {
      throw new Error(unknownWebCommandMessage());
    }

    const scripts = pkg?.scripts;
    const script = typeof scripts?.dev === 'string' && scripts.dev.trim() ? 'dev' : 'start';

    if (typeof scripts?.[script] === 'string' && scripts[script].trim()) {
      const args = script === 'dev' ? this.#devScriptHostArgs(scripts.dev) : [];

      return {
        command: 'npm',
        args: ['run', script, ...args],
        label: workbenchText(
          script === 'dev' ? 'workbenchRuntime.command.npmDev' : 'workbenchRuntime.command.npmStart',
        ),
        cwd: this.#runtimeCwdForPackageJson(packageJsonEntry[0]),
        setupCommands: await this.#previewSetupCommands(packageJsonEntry[0], pkg, forceInstall),
      };
    }

    throw new Error(unknownWebCommandMessage());
  }

  #findPackageJsonEntry(command?: PreviewCommand) {
    const candidates = Object.entries(this.files.get()).filter(
      ([filePath, dirent]) => dirent?.type === 'file' && this.#isPackageJsonPath(filePath),
    );

    // Prepare dependencies only for the directory in which the selected command will run.
    if (command) {
      return candidates.find(([path]) => this.#runtimeCwdForPackageJson(path) === command.cwd);
    }

    if (candidates.length <= 1) {
      return candidates[0];
    }

    /*
     * Multiple package.json (full-stack/monorepo generations): the preview must
     * run the BROWSABLE app, not e.g. a backend-only server picked by arbitrary
     * file order. Rank by: (1) has a `dev` script (a runnable dev server),
     * preferring one whose dev script looks like a frontend (vite/next/etc.);
     * (2) shallowest path (root over nested client/ or server/). This keeps the
     * preview pointed at the UI even when the model splits packages despite the
     * single-root-package.json requirement.
     */
    const depth = (p: string) => p.replaceAll('\\', '/').replace(/^\/+/, '').split('/').length;

    const scoreOf = ([filePath, dirent]: [string, (typeof candidates)[number][1]]) => {
      let dev: string | undefined;

      if (dirent?.type === 'file' && dirent.content) {
        try {
          dev = (JSON.parse(dirent.content) as { scripts?: Record<string, string> }).scripts?.dev;
        } catch {
          dev = undefined;
        }
      }

      const frontend = dev
        ? /\b(vite|next|astro|remix|react-scripts|nuxt|vue-cli-service|webpack)\b/i.test(dev)
        : false;

      // higher is better: frontend dev (3) > any dev (2) > none (0); shallower wins ties
      return (frontend ? 3 : dev ? 2 : 0) * 1000 - depth(filePath);
    };

    return candidates.slice().sort((a, b) => scoreOf(b) - scoreOf(a))[0];
  }

  #findIndexHtmlEntry() {
    return Object.entries(this.files.get()).find(([filePath, dirent]) => {
      return dirent?.type === 'file' && this.#isIndexHtmlPath(filePath);
    });
  }

  /** Only the exact HTML already hydrated for the current editor revision may open passively. */
  standalonePreviewSource(projectId: string, version: number | undefined) {
    const source = this.#singleHtmlArchive;

    if (
      !source ||
      source.projectId !== projectId ||
      this.#projectId !== projectId ||
      source.binding !== this.#projectStorageBinding ||
      source.viewEpoch !== this.#snapshotFileViewEpoch ||
      source.version !== version ||
      !this.filesHydrated.get() ||
      this.unsavedFiles.get().size ||
      this.previewStoppedByUser.get() ||
      this.previews.get().length ||
      this.previewServerState.get().status !== 'idle'
    ) {
      return undefined;
    }

    const file = this.files.get()[path.join(WORK_DIR, 'index.html')];

    return file?.type === 'file' && !file.isBinary && file.content === source.content && this.#canUseStaticHtmlPreview()
      ? source.content
      : undefined;
  }

  #canUseStaticHtmlPreview() {
    if (
      this.#findPackageJsonEntry() ||
      ['Procfile', 'go.mod', 'Cargo.toml', 'app.py', 'main.py'].some((name) =>
        this.#packageDirectoryHasFile('package.json', name),
      )
    ) {
      return false;
    }

    const indexHtmlEntry = this.#findIndexHtmlEntry();
    const indexHtmlFile = indexHtmlEntry?.[1];
    const content = indexHtmlFile?.type === 'file' && !indexHtmlFile.isBinary ? indexHtmlFile.content : undefined;

    if (!content) {
      return false;
    }

    return !/<script\b[^>]*\bsrc\s*=/i.test(content);
  }

  #isPackageJsonPath(filePath: string) {
    const normalizedPath = filePath.replaceAll('\\', '/').replace(/^\/+/, '');
    const normalizedWorkDir = WORK_DIR.replace(/^\/+/, '');

    return (
      normalizedPath === 'package.json' ||
      normalizedPath === `${normalizedWorkDir}/package.json` ||
      normalizedPath.endsWith('/package.json')
    );
  }

  #isIndexHtmlPath(filePath: string) {
    const normalizedPath = filePath.replaceAll('\\', '/').replace(/^\/+/, '');
    const normalizedWorkDir = WORK_DIR.replace(/^\/+/, '');

    return (
      normalizedPath === 'index.html' ||
      normalizedPath === `${normalizedWorkDir}/index.html` ||
      normalizedPath.endsWith('/index.html')
    );
  }

  #packageJsonCwd(packageJsonPath: string) {
    const normalizedPath = packageJsonPath.replaceAll('\\', '/').replace(/^\/+/, '');
    const workdirPrefix = `${WORK_DIR.replace(/^\/+/, '')}/`;

    const relativePath = normalizedPath.startsWith(workdirPrefix)
      ? normalizedPath.slice(workdirPrefix.length)
      : normalizedPath;

    const directory = relativePath.replace(/\/?package\.json$/, '');

    return directory && directory !== relativePath ? directory : undefined;
  }

  #runtimeCwdForPackageJson(packageJsonPath: string) {
    return this.#packageJsonCwd(packageJsonPath);
  }

  #installCommandForPackage(packageJsonPath: string, pkg: { packageManager?: string }): PreviewCommand {
    const cwd = this.#runtimeCwdForPackageJson(packageJsonPath);
    const packageManager = pkg.packageManager?.toLowerCase() ?? '';
    const hasPnpmLock = this.#packageDirectoryHasFile(packageJsonPath, 'pnpm-lock.yaml');
    const hasYarnLock = this.#packageDirectoryHasFile(packageJsonPath, 'yarn.lock');

    /*
     * Workspace pods run with NODE_ENV=production (the agent needs it for its own
     * security checks), which makes every package manager default to omitting
     * devDependencies. But the dev server itself (vite, @vitejs/plugin-react, the
     * framework CLI, …) lives in devDependencies, so a production install leaves
     * `npm run dev` failing with exit 127 ("vite: command not found") and a
     * permanently blank preview. Force dev dependencies in regardless of NODE_ENV.
     */
    if (packageManager.startsWith('pnpm') || hasPnpmLock) {
      return {
        command: 'pnpm',
        args: ['install', '--prod=false'],
        label: workbenchText('workbenchRuntime.command.pnpmInstall'),
        cwd,
      };
    }

    if (packageManager.startsWith('yarn') || hasYarnLock) {
      return {
        command: 'yarn',
        args: ['install', '--production=false'],
        label: workbenchText('workbenchRuntime.command.yarnInstall'),
        cwd,
      };
    }

    return {
      command: 'npm',
      args: ['install', '--include=dev', '--prefer-offline', '--no-audit', '--no-fund'],
      label: workbenchText('workbenchRuntime.command.npmInstall'),
      cwd,
    };
  }

  async #previewSetupCommands(
    packageJsonPath: string,
    pkg: PreviewPackageManifest & { packageManager?: string },
    forceInstall: boolean,
  ) {
    if (!forceInstall && (await this.#packageDirectoryHasInstalledPreviewDependencies(packageJsonPath, pkg))) {
      return [];
    }

    await this.#removeCorruptJsonLockfiles(packageJsonPath);

    return [this.#installCommandForPackage(packageJsonPath, pkg)];
  }

  /*
   * A corrupt or empty package-lock.json / npm-shrinkwrap.json makes `npm install`
   * abort before it does anything — npm parses the lockfile up front and dies with
   * "Unexpected end of JSON input". node_modules then never populates and the dev
   * server fails to boot with "Cannot find package 'vite'", leaving a permanently
   * blank preview. This happened to a cached template seeded with a truncated
   * lockfile. These files are machine-generated, so the safe recovery is to delete
   * an unparseable one and let the install regenerate it from package.json. Only
   * npm's lockfiles are JSON; yarn/pnpm lockfiles can't hit this failure mode.
   */
  async #removeCorruptJsonLockfiles(packageJsonPath: string) {
    const cwd = this.#runtimeCwdForPackageJson(packageJsonPath);

    for (const fileName of ['package-lock.json', 'npm-shrinkwrap.json']) {
      const relativePath = cwd ? `${cwd}/${fileName}` : fileName;

      let content: string;

      try {
        content = (await this.#runtime.readFile(relativePath)).content;
      } catch {
        // Absent (the common case) or unreadable — nothing to repair.
        continue;
      }

      const isCorrupt =
        !content.trim() ||
        (() => {
          try {
            JSON.parse(content);
            return false;
          } catch {
            return true;
          }
        })();

      if (!isCorrupt) {
        continue;
      }

      /*
       * try/catch (not .catch) so a synchronous throw — e.g. a runtime adapter
       * without deleteFile — can never abort preview-command detection.
       */
      try {
        await this.#runtime.deleteFile(relativePath);
        this.appendWorkspaceLog(workbenchText('workbenchRuntime.preview.corruptLockRemoved', { file: fileName }));
      } catch {
        this.appendWorkspaceLog(workbenchText('workbenchRuntime.preview.corruptLockRemoveFailed', { file: fileName }));
      }
    }
  }

  async #packageDirectoryHasInstalledPreviewDependencies(packageJsonPath: string, pkg: PreviewPackageManifest) {
    const cwd = this.#runtimeCwdForPackageJson(packageJsonPath);
    const nodeModulesPath = cwd ? `${cwd}/node_modules` : 'node_modules';

    return hasInstalledPreviewDependencies(pkg, (directory) => this.#runtime.listFiles(directory), nodeModulesPath);
  }

  async #packageDirectoryHasRuntimeDirectory(packageJsonPath: string, directoryName: string) {
    try {
      const cwd = this.#runtimeCwdForPackageJson(packageJsonPath) ?? '.';
      const nodes = await this.#runtime.listFiles(cwd);

      return nodes.some((node) => node.type === 'directory' && node.name === directoryName);
    } catch {
      return false;
    }
  }

  #packageDirectoryHasFile(packageJsonPath: string, fileName: string) {
    const files = this.files.get();
    const cwd = this.#packageJsonCwd(packageJsonPath);
    const relativePath = cwd ? `${cwd}/${fileName}` : fileName;
    const normalizedWorkDir = WORK_DIR.replace(/^\/+/, '');
    const candidates = new Set([relativePath, `${WORK_DIR}/${relativePath}`, `${normalizedWorkDir}/${relativePath}`]);

    return Array.from(candidates).some((candidate) => files[candidate]?.type === 'file');
  }

  #devScriptHostArgs(devScript: string) {
    if (!/^[\w./:= -]+$/.test(devScript)) {
      return [];
    }

    if (devScript.includes('--host') || devScript.includes(' -h ') || devScript.includes(' --hostname ')) {
      return [];
    }

    if (/^next dev(?:\s|$)/.test(devScript)) {
      return ['--', '-H', '0.0.0.0'];
    }

    return /^(?:vite|astro dev|nuxt dev)(?:\s|$)/.test(devScript) ? ['--', '--host', '0.0.0.0'] : [];
  }

  appendWorkspaceLog(event: CommandEvent | string) {
    const lines = workspaceLogLines(event);

    if (!lines.length) {
      return;
    }

    this.#pendingWorkspaceLogLines.push(...lines);

    /*
     * Only the high-frequency streamed stdout/stderr burst needs coalescing.
     * Discrete one-off status lines (and terminal exit/error events) flush
     * synchronously so callers that read workspaceLogs right after appending
     * still see them immediately.
     */
    const isStreamedOutput = typeof event !== 'string' && (event.type === 'stdout' || event.type === 'stderr');

    if (!isStreamedOutput) {
      this.flushWorkspaceLogs();

      return;
    }

    if (this.#workspaceLogFlushTimer) {
      return;
    }

    this.#workspaceLogFlushTimer = setTimeout(() => {
      this.#workspaceLogFlushTimer = undefined;
      this.#flushWorkspaceLogs();
    }, WORKSPACE_LOG_FLUSH_INTERVAL_MS);
  }

  /**
   * Flush buffered streamed log lines into the workspaceLogs atom in a single
   * store update. Exposed (not private) so tests and teardown paths can force a
   * synchronous flush; safe to call when nothing is buffered.
   */
  flushWorkspaceLogs() {
    if (this.#workspaceLogFlushTimer) {
      clearTimeout(this.#workspaceLogFlushTimer);
      this.#workspaceLogFlushTimer = undefined;
    }

    this.#flushWorkspaceLogs();
  }

  #flushWorkspaceLogs() {
    if (this.#pendingWorkspaceLogLines.length === 0) {
      return;
    }

    const incoming = this.#pendingWorkspaceLogLines;
    this.#pendingWorkspaceLogLines = [];
    this.workspaceLogs.set(appendWorkspaceLogLines(this.workspaceLogs.get(), incoming, WORKSPACE_LOG_LIMIT));
  }

  #dropResolvedAgentPatchLogs(relativePath: string) {
    const nextLogs = dropFailedPatchLogsForPath(this.workspaceLogs.get(), relativePath);

    if (nextLogs) {
      this.workspaceLogs.set(nextLogs);
    }
  }

  /** A confirmed replacement retires only earlier live failures, never a user review. */
  #retireSupersededFailures(confirmed: AgentPatchProposal) {
    const rows = this.agentPatchProposals.get();

    let remaining: typeof rows | undefined;

    const removed: string[] = [];

    for (const row of Object.values(rows)) {
      if (row.id === confirmed.id) {
        break;
      }

      if (
        row.filePath !== confirmed.filePath ||
        row.messageId === confirmed.messageId ||
        !canSupersedeFailedAgentPatch(row)
      ) {
        continue;
      }

      this.#deferredStartArtifacts.delete(row.artifactId);
      this.#deferredRefreshArtifacts.delete(row.artifactId);
      this.#agentPatchOriginals.delete(row.id);
      remaining ??= { ...rows };
      delete remaining[row.id];
      removed.push(row.id);
    }

    if (remaining) {
      this.agentPatchProposals.set(remaining);

      for (const id of removed) {
        this.#syncAgentPatchProposalToServer(id);
      }
    }
  }

  #retryResolvedMissingImportFailures() {
    const files = this.#workspaceImportValidationFiles();
    const projectId = this.#projectId;

    if (!projectId || this.#runtimeFilesLoadedProjectId !== projectId || files.size === 0) {
      return;
    }

    const newerPaths = new Set<string>();

    for (const proposal of Object.values(this.agentPatchProposals.get()).reverse()) {
      if (newerPaths.has(proposal.filePath)) {
        continue;
      }

      if (!proposal.enFlux && !proposal.tronquee && proposal.status !== 'rejected') {
        newerPaths.add(proposal.filePath);
      }

      if (proposal.status !== 'failed' || !canRetryAgentPatchAutomatically(proposal)) {
        continue;
      }

      const fingerprint = patchContentFingerprint(proposal.proposedContent);

      if (proposal.dependencyRetryFingerprint === fingerprint) {
        continue;
      }

      const resolved = proposal.missingImport
        ? Boolean(
            resolveImport(proposal.missingImport.importSpecifier, proposal.missingImport.filePath, new Map(files)),
          )
        : isResolvedMissingImportPatchFailure(proposal.error, files);

      if (!resolved) {
        continue;
      }

      /*
       * The first missing import may be just one of several. Do not spend
       * the retry while the rest of the graph is still being written.
       */
      try {
        checkSourceImports({ path: proposal.relativePath, content: proposal.proposedContent }, files);
      } catch {
        continue;
      }

      // A dependency arriving is only permission to revalidate, never proof of a successful write.
      this.agentPatchProposals.setKey(proposal.id, {
        ...proposal,
        status: 'pending',
        dependencyRetryFingerprint: fingerprint,
        updatedAt: new Date().toISOString(),
      });
      this.#syncAgentPatchProposalToServer(proposal.id);
    }
  }

  /**
   * Rend la main quand tout ce qui est en file — clôtures d'artefact, attente
   * des actions, synchronisation du stockage — est passé. Bornée : une action
   * « start » qui ne rend jamais la main ne doit pas retenir un point de
   * restauration pour toujours.
   */
  attendreLaFinDesTaches(delaiMaxMs = 90_000): Promise<void> {
    return Promise.race([
      this.#globalExecutionQueue,
      new Promise<void>((resoudre) => {
        setTimeout(resoudre, delaiMaxMs);
      }),
    ]);
  }

  /*
   * Chat can finish before the sampled parser or the deferred writes. A project
   * snapshot only describes this turn once all of its archives were acknowledged.
   */
  #checkpointCooldown = 0;
  #parsedTurns = new Set<string>();
  #savedBatches = new WeakSet<AbortController>();
  #checkpointWaiters = new Map<string, (cancel?: boolean) => void>();
  #turnCheckpoints = new Map<string, Promise<CheckpointResult>>();

  #turnBatches(messageId: string) {
    return Object.values(this.artifacts.get()).filter(
      ({ messageId: owner, batchController }) =>
        batchController && owner && (owner === messageId || decoderLane(owner)?.messageId === messageId),
    );
  }

  #readyForCheckpoint(messageId: string) {
    return (
      this.#parsedTurns.has(messageId) &&
      this.#turnBatches(messageId).every((artifact) => {
        const controller = artifact.batchController!;

        if (controller.signal.aborted || !artifact.closed || artifact.collectingBatch) {
          return false;
        }

        const files = Object.values(artifact.runner.actions.get()).some(
          ({ type }) => type === 'file' || type === 'diff',
        );

        return !files || this.#savedBatches.has(controller);
      })
    );
  }

  #waitForCheckpoint(messageId: string) {
    return new Promise<boolean>((resolve) => {
      const deadline = setTimeout(() => {
        this.#checkpointWaiters.delete(messageId);
        resolve(false);
        this.#reportCheckpointFailure();
      }, 90_000);
      const check = (cancel = false) => {
        if (!cancel && !this.#readyForCheckpoint(messageId)) {
          return;
        }

        clearTimeout(deadline);
        this.#checkpointWaiters.delete(messageId);
        resolve(!cancel);
      };
      this.#checkpointWaiters.set(messageId, check);
      check(this.#turnBatches(messageId).some((a) => a.batchController?.signal.aborted));
    });
  }

  #checkpointProgress(messageId: string) {
    this.#checkpointWaiters.get(messageId)?.();

    /*
     * A turn consisting only of a lane or a diff has no file tag in the
     * assistant text. Keep its restore point even without a Chat callback.
     */
    if (!this.#projectId || this.#turnCheckpoints.has(messageId) || !this.#readyForCheckpoint(messageId)) {
      return;
    }

    const writes = this.#turnBatches(messageId).flatMap((a) => [...(a.confirmedWrites?.keys() ?? [])]);

    if (!writes.length) {
      return;
    }

    void this.creerLePointDeRestaurationDuTour({
      messageId,
      label: workbenchText('workbenchRuntime.patch.checkpointLabel', { file: writes[0] }),
      statistiques: {},
    }).catch(() => {
      /* Already surfaced by the shared producer. */
    });
  }

  #checkpointError(code: string, status?: number) {
    return Object.assign(new Error(workbenchText('workbenchRuntime.patch.checkpointSkipped')), { code, status });
  }

  #checkSnapshotResponse(response: Response) {
    if (response.status === 429) {
      const value = response.headers.get('retry-after')?.trim();
      const until = value && /^\d+$/.test(value) ? Date.now() + Number(value) * 1000 : Date.parse(value ?? '');

      if (Number.isFinite(until)) {
        this.#checkpointCooldown = Math.max(this.#checkpointCooldown, until);
      }
    }

    if (!response.ok) {
      throw this.#checkpointError('CHECKPOINT_ENDPOINT_HTTP_ERROR', response.status);
    }
  }

  #reportCheckpointFailure() {
    const description = workbenchText('workbenchRuntime.patch.checkpointSkipped');
    this.appendWorkspaceLog(description);

    if (!this.actionAlert.get()) {
      this.actionAlert.set({
        type: 'warning',
        title: workbenchText('workbenchRuntime.patch.checkpointTitle'),
        description,
        content: '',
      });
    }
  }

  creerLePointDeRestaurationDuTour(input: TurnCheckpoint): Promise<CheckpointResult> {
    const projectId = this.#projectId;

    if (!projectId || !input.messageId) {
      return Promise.resolve({ ok: false });
    }

    /*
     * Keep the outcome even on a lost response. Replaying this non-idempotent
     * endpoint could spend quota twice and create another Git commit.
     */
    const existing = this.#turnCheckpoints.get(input.messageId);

    if (existing) {
      return existing;
    }

    const current = this.captureRuntimeScope();

    const task = this.#saveTurnCheckpoint(projectId, input, current).catch((error) => {
      if (current()) {
        this.#reportCheckpointFailure();
      }

      throw error;
    });
    this.#turnCheckpoints.set(input.messageId, task);

    return task;
  }

  async #saveTurnCheckpoint(
    projectId: string,
    input: TurnCheckpoint,
    current: () => boolean,
  ): Promise<CheckpointResult> {
    const review = this.agentPatchReviewRequired.get();

    if (review && !(await this.#waitForCheckpoint(input.messageId))) {
      return { ok: false };
    }

    await this.attendreLaFinDesTaches();

    if (!current() || (review && !this.#readyForCheckpoint(input.messageId))) {
      return { ok: false };
    }

    if (Date.now() < this.#checkpointCooldown) {
      throw this.#checkpointError('CHECKPOINT_RETRY_AFTER');
    }

    const form = new FormData();
    form.set('intent', 'checkpoint');
    form.set('messageId', input.messageId);
    form.set('label', input.label);

    if (input.conversationId) {
      form.set('conversationId', input.conversationId);
    }

    if (typeof input.turnIndex === 'number' && input.turnIndex >= 0) {
      form.set('turnIndex', String(input.turnIndex));
    }

    try {
      form.set('statistiques', JSON.stringify(input.statistiques ?? {}));
    } catch {
      form.set('statistiques', '{}');
    }

    const response = await fetch(`/api/projects/${encodeURIComponent(projectId)}/ide-panel/snapshots`, {
      method: 'POST',
      body: form,
      credentials: 'include',
    });

    this.#checkSnapshotResponse(response);

    const payload = (await response.json()) as { snapshot?: { id?: string }; commitSha?: string | null };

    if (!payload?.snapshot?.id) {
      throw this.#checkpointError('CHECKPOINT_RECEIPT_MISSING');
    }

    if (!current()) {
      return { ok: false };
    }

    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('vibecore:snapshots-changed', { detail: { messageId: input.messageId } }));
    }

    return { ok: true, commitSha: payload.commitSha ?? undefined };
  }

  addToExecutionQueue(callback: () => Promise<void>) {
    /*
     * Swallow per-task rejections here: a rejected queue promise would skip the `.then`
     * of every subsequently-enqueued task, permanently stalling the queue.
     */
    this.#globalExecutionQueue = this.#globalExecutionQueue
      .then(() => callback())
      .catch((error) => {
        console.error('Execution queue task failed', error);
      });
  }

  get previews() {
    return this.#previewsStore.previews;
  }

  get files() {
    return this.#filesStore.files;
  }

  get documents() {
    return this.#editorStore.documents;
  }

  get currentDocument(): ReadableAtom<EditorDocument | undefined> {
    return this.#editorStore.currentDocument;
  }

  get selectedFile(): ReadableAtom<string | undefined> {
    return this.#editorStore.selectedFile;
  }

  get firstArtifact(): ArtifactState | undefined {
    return this.#getArtifact(this.artifactIdList[0]);
  }

  get filesCount(): number {
    return this.#filesStore.filesCount;
  }

  get showTerminal() {
    return this.#terminalStore.showTerminal;
  }
  get boltTerminal() {
    return this.#terminalStore.boltTerminal;
  }
  get alert() {
    return this.actionAlert;
  }
  clearAlert() {
    this.actionAlert.set(undefined);
  }

  get SupabaseAlert() {
    return this.supabaseAlert;
  }

  clearSupabaseAlert() {
    this.supabaseAlert.set(undefined);
  }

  get DeployAlert() {
    return this.deployAlert;
  }

  clearDeployAlert() {
    this.deployAlert.set(undefined);
  }

  toggleTerminal(value?: boolean) {
    this.#terminalStore.toggleTerminal(value);
  }

  attachTerminal(terminal: ITerminal, command?: string, paneKey?: number) {
    this.#terminalStore.attachTerminal(terminal, command, paneKey);
  }
  attachBoltTerminal(terminal: ITerminal) {
    this.#terminalStore.attachBoltTerminal(terminal);
  }

  restartBoltTerminal(terminal: ITerminal) {
    this.#terminalStore.restartBoltTerminal(terminal);
  }

  restartTerminal(terminal: ITerminal, command?: string) {
    this.#terminalStore.restartTerminal(terminal, command);
  }

  detachTerminal(terminal: ITerminal) {
    this.#terminalStore.detachTerminal(terminal);
  }

  onTerminalResize(cols: number, rows: number) {
    this.#terminalStore.onTerminalResize(cols, rows);
  }

  setDocuments(files: FileMap) {
    (globalThis as any).__vibecoreStartupMark?.('documents-set');

    /*
     * Pass the dirty set so the editor keeps unsaved edits instead of resetting
     * them to on-disk content when the file tree updates for any reason.
     */
    this.#editorStore.setDocuments(files, this.unsavedFiles.get());

    if (this.#filesStore.filesCount > 0 && this.currentDocument.get() === undefined) {
      // we find the first file and select it
      for (const [filePath, dirent] of Object.entries(files)) {
        if (dirent?.type === 'file') {
          this.setSelectedFile(filePath);
          break;
        }
      }
    }
  }

  /**
   * L'agent LIT le projet : la demande part, avec les fichiers tels qu'ils sont.
   * Appelé à la préparation de chaque requête de conversation.
   */
  noterLaLectureDeLAgent() {
    this.#lectureDeLAgent = {
      fichiers: this.#filesStore.files.get(),
      instant: ++this.#horloge,
      sourceVersion: this.#projectId ? this.#readFileSourceVersion(this.#projectId) : undefined,
    };
  }

  setShowWorkbench(show: boolean) {
    this.showWorkbench.set(show);
  }

  setCurrentDocumentContent(newContent: string) {
    const filePath = this.currentDocument.get()?.filePath;

    if (!filePath) {
      return;
    }

    this.setDocumentContent(filePath, newContent);
  }

  setDocumentContent(filePath: string, newContent: string) {
    if (!this.#editorStore.documents.get()[filePath]) {
      return;
    }

    if (filePath === this.selectedFile.get()) {
      this.#selectedFileReadVersion++;
    }

    const originalContent = this.#filesStore.getFile(filePath)?.content;
    const saveKey = `${this.#projectStorageBinding}:${filePath}`;

    const unsavedChanges =
      this.#unconfirmedEditorFiles.has(filePath) ||
      this.#pendingFileSaves.has(saveKey) ||
      (originalContent !== undefined && originalContent !== newContent);
    this.#editorStore.updateFile(filePath, newContent);

    const previousUnsavedFiles = this.unsavedFiles.get();

    if (previousUnsavedFiles.has(filePath) === unsavedChanges) {
      return;
    }

    const newUnsavedFiles = new Set(previousUnsavedFiles);

    if (unsavedChanges) {
      newUnsavedFiles.add(filePath);
    } else {
      newUnsavedFiles.delete(filePath);
    }

    this.unsavedFiles.set(newUnsavedFiles);
  }

  scheduleFileAutosave(filePath: string, content: string, delayMs = 800) {
    const previousTimer = this.#autosaveTimers.get(filePath);

    if (previousTimer) {
      clearTimeout(previousTimer);
    }

    const timer = setTimeout(() => {
      this.#autosaveTimers.delete(filePath);

      const document = this.#editorStore.documents.get()[filePath];
      const persistedFile = this.#filesStore.getFile(filePath);

      if (!document || document.value !== content || persistedFile?.content === content) {
        return;
      }

      this.saveFile(filePath).catch((error) => {
        console.error(`Autosave failed for ${filePath}`, error);

        /*
         * Surface autosave failures instead of swallowing them — silent loss of
         * edits is the worst outcome. Dedupe per file (toastId) so a repeatedly
         * failing autosave shows one non-stacking toast; the file stays in the
         * unsaved set so a manual save can still retry.
         */
        toast.error(
          workbenchText('workbenchRuntime.files.autosaveFailed', { file: filePath.split('/').pop() ?? filePath }),
          {
            toastId: `autosave-fail-${filePath}`,
          },
        );
      });
    }, delayMs);

    this.#autosaveTimers.set(filePath, timer);
  }

  setCurrentDocumentScrollPosition(position: ScrollPosition) {
    const editorDocument = this.currentDocument.get();

    if (!editorDocument) {
      return;
    }

    const { filePath } = editorDocument;

    this.#editorStore.updateScrollPosition(filePath, position);
  }

  setSelectedFile(filePath: string | undefined) {
    (globalThis as any).__vibecoreStartupMark?.('selection-set');
    this.#editorStore.setSelectedFile(filePath);
    void this.#rafraichirDepuisLeRuntime(filePath);
  }

  refreshSelectedFile() {
    return this.#rafraichirDepuisLeRuntime(this.selectedFile.get());
  }

  /**
   * À l'ouverture d'un fichier, on relit la version du runtime.
   *
   * BUG-CREATE-011 : l'éditeur servait le contenu de `ide-state`, la mémoire
   * LOCALE de l'appareil. Un fichier modifié ailleurs s'ouvrait donc périmé.
   *
   * Deux garde-fous : une frappe NON ENREGISTRÉE n'est jamais écrasée — c'est le
   * travail de l'utilisateur, il prime sur tout — et une lecture impossible
   * laisse le tampon tel quel plutôt que d'inventer un contenu.
   */
  async #rafraichirDepuisLeRuntime(filePath: string | undefined) {
    const readVersion = ++this.#selectedFileReadVersion;

    if (!filePath || this.unsavedFiles.get().has(filePath)) {
      return;
    }

    const viewEpoch = this.#snapshotFileViewEpoch;
    const scopeIsCurrent = this.captureRuntimeScope();

    const issue = await this.#filesStore
      .adoptRemoteContent(
        filePath,
        () =>
          readVersion === this.#selectedFileReadVersion &&
          viewEpoch === this.#snapshotFileViewEpoch &&
          scopeIsCurrent() &&
          !this.unsavedFiles.get().has(filePath),
      )
      .catch(() => 'illisible' as const);

    if (issue === 'adopte') {
      this.setDocuments(this.#filesStore.files.get());
    }
  }

  async saveFile(filePath: string, options?: SaveFileOptions) {
    return this.#saveDocument(filePath, options);
  }

  async #saveDocument(filePath: string, options?: SaveFileOptions, proposalContent?: string) {
    const pendingAutosave = this.#autosaveTimers.get(filePath);

    if (pendingAutosave) {
      clearTimeout(pendingAutosave);
      this.#autosaveTimers.delete(filePath);
    }

    const documents = this.#editorStore.documents.get();
    const document = documents[filePath];

    if (document === undefined) {
      return undefined;
    }

    /*
     * For scoped locks, we would need to implement diff checking here
     * to determine if the user is modifying existing code or just adding new code
     * This is a more complex feature that would be implemented in a future update
     */

    const binding = this.#projectStorageBinding;
    const saveKey = `${binding}:${filePath}`;
    this.#pendingFileSaves.set(saveKey, (this.#pendingFileSaves.get(saveKey) ?? 0) + 1);

    const hydratedOrigin = this.#editorOrigins.get(filePath);
    const previousLocal = this.#filesStore.getFile(filePath)?.content;

    let effectiveContent: string;

    try {
      effectiveContent = await this.#filesStore.saveFile(filePath, proposalContent ?? document.value, options);
    } finally {
      const remaining = (this.#pendingFileSaves.get(saveKey) ?? 1) - 1;

      if (remaining > 0) {
        this.#pendingFileSaves.set(saveKey, remaining);
      } else {
        this.#pendingFileSaves.delete(saveKey);
      }
    }

    if (binding !== this.#projectStorageBinding) {
      return undefined;
    }

    if (
      hydratedOrigin &&
      hydratedOrigin.binding === binding &&
      this.#editorOrigins.get(filePath) === hydratedOrigin &&
      hydratedOrigin.localContent === previousLocal &&
      !this.#enregistrementsDeLAgent.has(filePath)
    ) {
      hydratedOrigin.localContent = effectiveContent;
    }

    if (binding === this.#projectStorageBinding) {
      this.#projectStorageSaveVersions.set(filePath, (this.#projectStorageSaveVersions.get(filePath) ?? 0) + 1);
    }

    if (!this.#enregistrementsDeLAgent.has(filePath)) {
      this.#enregistrementsUtilisateur.set(filePath, ++this.#horloge);
    }

    // An older save receipt cannot acknowledge edits made while its write was pending.
    const currentDocument = this.#editorStore.documents.get()[filePath];
    const newUnsavedFiles = new Set(this.unsavedFiles.get());

    if (
      proposalContent === undefined &&
      currentDocument?.value === document.value &&
      !this.#pendingFileSaves.has(saveKey) &&
      !this.#unconfirmedEditorFiles.has(filePath)
    ) {
      newUnsavedFiles.delete(filePath);
    }

    this.unsavedFiles.set(newUnsavedFiles);

    // Agent saves publish history and applied events only after read-back confirms the payload.
    if (!this.#enregistrementsDeLAgent.has(filePath)) {
      void fileHistoryStore.capture(filePath, effectiveContent, 'save');
      this.#emitFileApplied(filePath, 'user');
    }

    return effectiveContent;
  }

  async writeFileContent(filePath: string, content: string) {
    const documents = this.#editorStore.documents.get();

    if (documents[filePath]) {
      this.#editorStore.updateFile(filePath, content);
    }

    const binding = this.#projectStorageBinding;
    await this.#filesStore.saveFile(filePath, content);

    if (binding === this.#projectStorageBinding) {
      this.#projectStorageSaveVersions.set(filePath, (this.#projectStorageSaveVersions.get(filePath) ?? 0) + 1);
    }

    const newUnsavedFiles = new Set(this.unsavedFiles.get());
    newUnsavedFiles.delete(filePath);
    this.unsavedFiles.set(newUnsavedFiles);

    // Append a File History version for this programmatic/agent write.
    void fileHistoryStore.capture(filePath, content, 'agent');

    this.#emitFileApplied(filePath, 'user');
  }

  /**
   * Restore a File History version append-only: write its content to disk and
   * record it as a NEW version (`source: 'restore'`) so nothing in the history
   * is lost. Returns the created version, or undefined if the content already
   * matches the latest (no-op restore).
   */
  async restoreFileVersion(filePath: string, content: string, restoredFromSeq: number) {
    const documents = this.#editorStore.documents.get();

    if (documents[filePath]) {
      this.#editorStore.updateFile(filePath, content);
    }

    const binding = this.#projectStorageBinding;
    await this.#filesStore.saveFile(filePath, content);

    if (binding === this.#projectStorageBinding) {
      this.#projectStorageSaveVersions.set(filePath, (this.#projectStorageSaveVersions.get(filePath) ?? 0) + 1);
    }

    const newUnsavedFiles = new Set(this.unsavedFiles.get());
    newUnsavedFiles.delete(filePath);
    this.unsavedFiles.set(newUnsavedFiles);

    const version = await fileHistoryStore.capture(filePath, content, 'restore', { restoredFromSeq });
    this.#emitFileApplied(filePath, 'user');

    return version;
  }

  async saveCurrentDocument(intent?: 'explicit-save') {
    return this.#saveEditorDocument(() => this.currentDocument.get(), intent);
  }

  async saveExplicitTab(filePath: string) {
    return this.#saveEditorDocument(() => this.#editorStore.documents.get()[filePath], 'explicit-save');
  }

  async #saveEditorDocument(readTarget: () => ReturnType<typeof this.currentDocument.get>, intent?: 'explicit-save') {
    const currentDocument = readTarget();

    if (currentDocument === undefined) {
      return undefined;
    }

    const binding = this.#projectStorageBinding;
    const origin = this.#editorOrigins.get(currentDocument.filePath);
    const priorLocal = origin?.localContent;
    const initialContent = this.#filesStore.getFile(currentDocument.filePath)?.content;
    const epoch = this.#snapshotFileViewEpoch;
    const projectId = this.#projectId;
    const session = this.workspaceStatus.get();
    const sameScope = this.captureRuntimeScope();
    const receipt: FileWriteReceipt = {};
    const content = await this.saveFile(currentDocument.filePath, { receipt });

    if (
      binding !== this.#projectStorageBinding ||
      content === undefined ||
      readTarget()?.filePath !== currentDocument.filePath ||
      readTarget()?.value !== currentDocument.value
    ) {
      return undefined;
    }

    if (
      intent === 'explicit-save' &&
      this.#runtime.mode === 'webcontainer' &&
      receipt.persistence === 'runtime-only' &&
      origin?.binding === binding &&
      origin.epoch === epoch &&
      priorLocal === initialContent &&
      projectId &&
      session?.runtimeMode === 'webcontainer' &&
      session.metadata?.projectId === projectId &&
      session.id === (session.metadata.workspaceId ?? projectId) &&
      this.#editorOrigins.get(currentDocument.filePath) === origin
    ) {
      const { filePath } = currentDocument;
      this.#editorOrigins.delete(filePath);
      this.#unconfirmedEditorFiles.add(filePath);
      this.unsavedFiles.set(new Set(this.unsavedFiles.get()).add(filePath));

      try {
        const zip = new JSZip();
        zip.file(origin.path, content);

        const zipBase64 = await zip.generateAsync({ type: 'base64' });

        if (!sameScope() || epoch !== this.#snapshotFileViewEpoch || this.workspaceStatus.get()?.id !== session.id) {
          return undefined;
        }

        const response = await fetch(`/api/projects/${encodeURIComponent(projectId)}/files/import/zip`, {
          method: 'POST',
          redirect: 'error',
          credentials: 'include',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            editorSessionId: session.id,
            sourceVersion: origin.version,
            previousContents: { [origin.path]: origin.content },
            zipBase64,
          }),
        });
        const data = response.ok
          ? ((await response.json()) as {
              editorSave?: { projectId?: unknown; sessionId?: unknown; path?: unknown; version?: unknown };
            } | null)
          : undefined;

        const ack = data?.editorSave;

        if (
          ack?.projectId === projectId &&
          ack.sessionId === session.id &&
          ack.path === origin.path &&
          typeof ack.version === 'number' &&
          Number.isSafeInteger(ack.version) &&
          ack.version > origin.version &&
          sameScope() &&
          epoch === this.#snapshotFileViewEpoch &&
          this.workspaceStatus.get()?.id === session.id &&
          !this.#editorOrigins.has(currentDocument.filePath)
        ) {
          this.#editorOrigins.set(currentDocument.filePath, {
            ...origin,
            version: ack.version,
            content,
            localContent: content,
          });
          receipt.persistence = 'manifest';
          this.#unconfirmedEditorFiles.delete(filePath);

          if (
            this.#editorStore.documents.get()[filePath]?.value === currentDocument.value &&
            !this.#pendingFileSaves.has(`${binding}:${filePath}`)
          ) {
            const remaining = new Set(this.unsavedFiles.get());
            remaining.delete(filePath);
            this.unsavedFiles.set(remaining);
          }
        }
      } catch {
        // Keep the completed local write. Only fresh hydration can establish a new origin.
      }

      if (
        !sameScope() ||
        epoch !== this.#snapshotFileViewEpoch ||
        this.workspaceStatus.get()?.id !== session.id ||
        readTarget()?.filePath !== currentDocument.filePath ||
        readTarget()?.value !== currentDocument.value
      ) {
        return undefined;
      }
    }

    return { filePath: currentDocument.filePath, persistence: receipt.persistence };
  }

  resetCurrentDocument() {
    const currentDocument = this.currentDocument.get();

    if (currentDocument === undefined) {
      return;
    }

    const { filePath } = currentDocument;
    const file = this.#filesStore.getFile(filePath);

    if (!file) {
      return;
    }

    this.setCurrentDocumentContent(file.content);
  }

  /**
   * Formats the current editor buffer in place with Prettier. Rejects (without
   * mutating the buffer) when no document is open, the file type is
   * unsupported, or the content fails to parse — callers surface the error.
   */
  async formatCurrentDocument(filePath = this.selectedFile.get()) {
    const currentDocument = filePath ? this.#editorStore.documents.get()[filePath] : undefined;

    if (currentDocument === undefined) {
      throw new Error(workbenchText('workbenchRuntime.files.noOpenFile'));
    }

    const { filePath: documentPath, value } = currentDocument;

    /*
     * Don't rewrite a locked file's content via format — same lock enforcement as
     * the editor (read-only), AI writes, Search, and the file-tree ops.
     */
    if (this.isFileLocked(documentPath).locked) {
      this.actionAlert.set({
        type: 'warning',
        title: workbenchText('workbenchRuntime.files.lockedTitle'),
        description: workbenchText('workbenchRuntime.files.formatLocked', { file: documentPath }),
        content: '',
        source: 'preview',
      });

      return;
    }

    const { formatDocument } = await import('~/utils/formatDocument');
    const formatted = await formatDocument(value, documentPath);

    if (formatted !== value) {
      this.setDocumentContent(documentPath, formatted);
    }
  }

  /**
   * Save the current editor draft before starting a publication request.
   * A save receipt is scoped to its original project/runtime; never continue a
   * snapshot across navigation or silently publish edits made during the save.
   */
  async withSavedFilesForPublication<T>(
    projectId: string,
    publish: () => Promise<T>,
    workspaceId?: string,
  ): Promise<T> {
    const isCurrentScope = this.captureRuntimeScope();
    const binding = this.#projectStorageBinding;

    const assertScope = () => {
      if (this.#projectId !== projectId || !isCurrentScope()) {
        throw new PublicationSaveError('PUBLICATION_SAVE_SCOPE_CHANGED');
      }
    };

    const assertWorkspace = async () => {
      if (this.#runtime.mode === 'remote-kubernetes') {
        /*
         * Query the bound adapter, not the requested id: querying the latter
         * would prove only that a different target exists, not what we saved.
         */
        const session = await this.#runtime.getWorkspaceStatus();
        assertScope();

        if (!workspaceId || session.id !== workspaceId) {
          throw new PublicationSaveError('PUBLICATION_SAVE_WORKSPACE_CHANGED');
        }
      }
    };

    assertScope();

    const releaseAction = this.#acquireWorkspaceAction('publish', projectId, workspaceId?.trim());

    if (!releaseAction) {
      throw new PublicationSaveError('PUBLICATION_SAVE_RESTORE_IN_PROGRESS');
    }

    try {
      await assertWorkspace();
      assertScope();

      if (this.#unconfirmedEditorFiles.size > 0) {
        throw new PublicationSaveError('PUBLICATION_FILES_NOT_SAVED');
      }

      for (const filePath of [...this.unsavedFiles.get()]) {
        assertScope();
        await this.saveFile(filePath);
      }

      assertScope();
      await assertWorkspace();
      assertScope();

      if (
        this.unsavedFiles.get().size > 0 ||
        [...this.#pendingFileSaves.keys()].some((key) => key.startsWith(`${binding}:`))
      ) {
        throw new PublicationSaveError('PUBLICATION_FILES_NOT_SAVED');
      }

      // Invoke synchronously after the last guard: no extra await before POST.
      return await publish();
    } finally {
      releaseAction();
    }
  }

  async saveAllFiles() {
    for (const filePath of this.unsavedFiles.get()) {
      await this.saveFile(filePath);
    }
  }

  getFileModifcations() {
    return this.#filesStore.getFileModifications();
  }

  getModifiedFiles() {
    return this.#filesStore.getModifiedFiles();
  }

  resetAllFileModifications() {
    this.#filesStore.resetFileModifications();
  }

  setAgentPatchReviewRequired(required: boolean) {
    this.agentPatchReviewRequired.set(required);
  }

  dismissAgentPatchProposal(proposalId: string) {
    const proposal = this.agentPatchProposals.get()[proposalId];

    if (!proposal) {
      return;
    }

    this.agentPatchProposals.setKey(proposalId, {
      ...proposal,
      status: proposal.status === 'accepted' ? 'accepted' : 'rejected',
      updatedAt: new Date().toISOString(),
    });
    this.#syncAgentPatchProposalToServer(proposalId);
  }

  async rejectAgentPatchProposal(proposalId: string) {
    const proposal = this.agentPatchProposals.get()[proposalId];

    if (!proposal) {
      return;
    }

    const artifact = this.#getArtifact(proposal.artifactId);

    artifact?.runner.skipAction(proposal.actionId);
    this.#agentPatchOriginals.delete(proposal.id);
    this.agentPatchProposals.setKey(proposalId, {
      ...proposal,
      status: 'rejected',
      updatedAt: new Date().toISOString(),
    });
    this.#syncAgentPatchProposalToServer(proposalId);
    this.#dropResolvedAgentPatchLogs(proposal.relativePath);
    this.#maybeRunDeferredStart(proposal.artifactId);
    this.appendWorkspaceLog(workbenchText('workbenchRuntime.patch.rejected', { file: proposal.relativePath }));
  }

  async applyAutomaticAgentPatchProposal(proposalId: string, retry = false) {
    const proposal = this.agentPatchProposals.get()[proposalId];

    if (!proposal || !canRetryAgentPatchAutomatically(proposal) || (!retry && proposal.status !== 'pending')) {
      return 'ignored' as const;
    }

    return this.acceptAgentPatchProposal(proposalId, undefined, { automatic: true });
  }

  async retryAutomaticAgentPatchProposals(proposalIds: string[]) {
    const proposals = this.agentPatchProposals.get();

    const candidates = proposalIds.flatMap((id) => {
      const proposal = proposals[id];
      return proposal && canRetryAgentPatchAutomatically(proposal)
        ? [{ id, filePath: proposal.relativePath, content: proposal.proposedContent }]
        : [];
    });
    const results: Array<{
      id: string;
      status: Awaited<ReturnType<WorkbenchStore['applyAutomaticAgentPatchProposal']>>;
    }> = [];

    for (const proposal of topologicallySortFileActions(candidates).ordered) {
      results.push({ id: proposal.id, status: await this.applyAutomaticAgentPatchProposal(proposal.id, true) });
    }

    return results;
  }

  async acceptAgentPatchProposal(
    proposalId: string,
    acceptedHunkIds?: string[],
    options: { automatic?: boolean } = {},
  ): Promise<'accepted' | 'failed' | 'ignored' | 'rejected'> {
    const proposal = this.agentPatchProposals.get()[proposalId];

    /*
     * Une proposition encore EN FLUX n'est qu'un morceau : l'accepter écrirait le
     * fragment et marquerait l'action exécutée, ce qui ferait jeter la vraie
     * fermeture (voir `AgentPatchProposal.enFlux`). Vaut pour l'application
     * automatique comme pour un clic.
     */
    if (
      !proposal ||
      proposal.status === 'applying' ||
      proposal.stopped ||
      proposal.enFlux ||
      (options.automatic && !canRetryAgentPatchAutomatically(proposal))
    ) {
      return 'ignored';
    }

    const signal = this.#getArtifact(proposal.artifactId)?.batchController?.signal;

    if (signal?.aborted) {
      return 'ignored';
    }

    const runtime = this.#runtime;
    const projectId = this.#projectId;
    const binding = this.#projectStorageBinding;

    const sameWorkspace = () =>
      this.#runtime === runtime && this.#projectId === projectId && this.#projectStorageBinding === binding;

    const scopeIsCurrent = () => !signal?.aborted && sameWorkspace();

    const acceptedIds = acceptedHunkIds?.length ? acceptedHunkIds : proposal.hunks.map((hunk) => hunk.id);

    if (!acceptedIds.length) {
      await this.rejectAgentPatchProposal(proposalId);
      return 'rejected';
    }

    /*
     * Enforce the file lock on the review-and-accept path, just like the editor,
     * Search, formatCurrentDocument, and the non-streaming AI write do. Without
     * this a user who locked a file to protect it could have it silently
     * overwritten on disk by clicking Accept / Accept-all, defeating the lock
     * feature for the entire agent-patch journey.
     */
    if (this.isFileLocked(proposal.filePath).locked) {
      const message = workbenchText('workbenchRuntime.patch.locked', { file: proposal.relativePath });
      this.agentPatchProposals.setKey(proposalId, {
        ...proposal,
        status: 'failed',
        updatedAt: new Date().toISOString(),
        error: message,
      });
      this.#syncAgentPatchProposalToServer(proposalId);
      this.actionAlert.set({
        type: 'warning',
        title: workbenchText('workbenchRuntime.files.lockedTitle'),
        description: message,
        content: message,
        source: 'preview',
      });
      this.appendWorkspaceLog(workbenchText('workbenchRuntime.patch.lockedLog', { file: proposal.relativePath }));

      return 'ignored';
    }

    this.agentPatchProposals.setKey(proposalId, {
      ...proposal,
      status: 'applying',
      validationDiagnostic: undefined,
      updatedAt: new Date().toISOString(),
      error: undefined,
    });
    this.#syncAgentPatchProposalToServer(proposalId);

    /*
     * Serialize the whole apply per file path: two multi-agent lanes writing the
     * same file (package.json / index.html) at once made the remote diverge from
     * the base each lane computed against, failing with "Remote file changed
     * since it was loaded" instead of merging. One-at-a-time per path removes the
     * interleave; different paths still apply concurrently.
     */
    return this.#agentPatchApplyMutex.run(proposal.filePath, async () => {
      /*
       * BUG-SELFREPAIR-RUNAWAY-LOOP-001 — per-file backoff. Once the same file
       * has been patched several times inside the window, each further apply
       * waits exponentially longer (capped), so a repair loop drains slowly and
       * visibly instead of hammering write/reload/checkpoint back-to-back.
       */
      const backoffMs = this.#agentPatchFloodGuard.backoffDelayMs(proposal.relativePath);

      if (backoffMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, backoffMs));
      }

      if (!scopeIsCurrent()) {
        return 'ignored';
      }

      let applyStage: AgentPatchApplyStage = 'diff';

      try {
        let acceptedContent = applyReviewableDiffHunks({
          originalContent: proposal.originalContent,
          proposedContent: proposal.proposedContent,
          hunks: proposal.hunks,
          acceptedHunkIds: acceptedIds,
        });

        applyStage = 'validation';

        try {
          await this.#validateAgentPatchProposal(proposal, acceptedContent);
        } catch (validationError) {
          if (!scopeIsCurrent()) {
            return 'ignored';
          }

          /*
           * The hunk-applied content failed validation. Recover where possible
           * instead of hard-failing (and repeatedly toasting "Couldn't apply …"):
           * JSON files MERGE the agent's intent onto the current file (bug #21),
           * and non-JSON files fall back to the complete emitted file when the
           * whole proposal was accepted and that full content validates on its
           * own. resolveFailedAgentPatchContent re-throws when no VALID fallback
           * exists, so truncated/invalid streams still fail loudly.
           */
          acceptedContent = await resolveFailedAgentPatchContent(
            {
              relativePath: proposal.relativePath,
              acceptedContent,
              proposedContent: proposal.proposedContent,
              acceptedEveryHunk:
                proposal.hunks.length > 0 && proposal.hunks.every((hunk) => acceptedIds.includes(hunk.id)),
              currentContent: this.#filesStore.getFile(proposal.filePath)?.content ?? proposal.originalContent,
              validationError,
            },
            {
              validate: (content) => this.#validateAgentPatchProposal(proposal, content),
              mergeJson: (current, proposed) =>
                mergeJsonContent(current, proposed, { jsonc: isJsoncFile(proposal.relativePath) }),
              scaffoldPackageJson: () =>
                `${JSON.stringify({ name: 'app', private: true, version: '0.0.0', type: 'module' }, null, 2)}\n`,
              onLog: (message) => {
                if (scopeIsCurrent()) {
                  this.appendWorkspaceLog(message);
                }
              },
            },
          );
        }

        /*
         * Reconcile against the freshest local content BEFORE writing so a parallel
         * multi-agent lane's changes (package.json deps, the entry index.html)
         * aren't clobbered. Under #agentPatchApplyMutex this observes the previous
         * same-path lane's applied result; JSON unions both edits, other files keep
         * ours (coherent last-write-wins). The write path below returns the payload
         * actually saved, which must be read back before acceptance.
         */
        if (!scopeIsCurrent()) {
          return 'ignored';
        }

        const liveProposal = this.agentPatchProposals.get()[proposalId];

        if (
          options.automatic &&
          (!liveProposal ||
            liveProposal.status !== 'applying' ||
            liveProposal.proposedContent !== proposal.proposedContent ||
            !canRetryAgentPatchAutomatically({ ...liveProposal, status: 'pending' }))
        ) {
          return 'ignored';
        }

        const freshBeforeWrite = this.#filesStore.getFile(proposal.filePath)?.content;

        if (options.automatic && this.unsavedFiles.get().has(proposal.filePath)) {
          const localContent =
            this.#editorStore.documents.get()[proposal.filePath]?.value ?? freshBeforeWrite ?? proposal.originalContent;
          return this.#mettreEnConflit(proposal, localContent, acceptedContent);
        }

        /*
         * CE QUE L'UTILISATEUR ENREGISTRE FAIT FOI (décision d'Avi, 2026-10-01).
         *
         * Le fichier a été enregistré par l'utilisateur depuis que l'agent l'a lu :
         * l'agent refait sa modification sur la version à jour (fusion à trois
         * voies, base = ce qu'il avait lu). Si les deux ne se combinent pas, il
         * n'écrit RIEN — la proposition attend la revue, et l'utilisateur est
         * prévenu. Mesuré avant ce garde-fou : trois fois sur trois, la ligne de
         * l'utilisateur disparaissait sans un mot.
         */
        const lu = proposal.contenuLu ?? proposal.originalContent;

        const enregistreDepuisLaLecture =
          (this.#enregistrementsUtilisateur.get(proposal.filePath) ?? 0) > (proposal.lueA ?? 0);

        let fusionne = false;

        if (
          enregistreDepuisLaLecture &&
          freshBeforeWrite !== undefined &&
          freshBeforeWrite !== lu &&
          freshBeforeWrite !== acceptedContent
        ) {
          const fusion = fusionnerATroisVoies(lu, acceptedContent, freshBeforeWrite);

          if (!fusion.propre) {
            return this.#mettreEnConflit(proposal, freshBeforeWrite, acceptedContent);
          }

          acceptedContent = fusion.contenu;
          fusionne = true;
          this.appendWorkspaceLog(
            workbenchText('workbenchRuntime.patch.fusionneAvecUtilisateur', { file: proposal.relativePath }),
          );
          toast.info(workbenchText('workbenchRuntime.patch.fusionneAvecUtilisateur', { file: proposal.relativePath }), {
            toastId: `fusion-utilisateur-${proposal.relativePath}`,
          });
        }

        if (
          !fusionne &&
          freshBeforeWrite !== undefined &&
          freshBeforeWrite !== proposal.originalContent &&
          freshBeforeWrite !== acceptedContent
        ) {
          const reconciled = reconcileRemoteWrite(proposal.relativePath, freshBeforeWrite, acceptedContent);

          if (reconciled !== acceptedContent) {
            acceptedContent = reconciled;
            this.appendWorkspaceLog(
              workbenchText('workbenchRuntime.patch.reconciled', { file: proposal.relativePath }),
            );
          }
        }

        applyStage = 'save';

        let writtenContent: string;
        acceptedContent = sanitizeFileContent(acceptedContent, proposal.relativePath).sanitized;

        const fileExistsInEditor = Boolean(this.#editorStore.documents.get()[proposal.filePath]);

        if (fileExistsInEditor) {
          const previousDocument = this.#editorStore.documents.get()[proposal.filePath];

          if (!options.automatic) {
            this.#editorStore.updateFile(proposal.filePath, acceptedContent);
          }

          /*
           * onRemoteConflict:'reconcile' — if the file still changed under us (the
           * store/remote briefly out of sync), merge/adopt instead of failing the
           * lane with "Remote file changed since it was loaded".
           */
          this.#enregistrementsDeLAgent.add(proposal.filePath);

          try {
            const saved = options.automatic
              ? await this.#saveDocument(
                  proposal.filePath,
                  { onRemoteConflict: 'reconcile', deferUntilWritten: true },
                  acceptedContent,
                )
              : await this.saveFile(proposal.filePath, { onRemoteConflict: 'reconcile' });

            if (!scopeIsCurrent()) {
              return 'ignored';
            }

            if (saved === undefined) {
              throw Object.assign(new Error(), { code: 'AGENT_WRITE_NOT_CONFIRMED' });
            }

            if (
              options.automatic &&
              this.#editorStore.documents.get()[proposal.filePath] === previousDocument &&
              !this.unsavedFiles.get().has(proposal.filePath)
            ) {
              this.#editorStore.updateFile(proposal.filePath, saved);
            }

            writtenContent = saved;
          } finally {
            if (sameWorkspace()) {
              this.#enregistrementsDeLAgent.delete(proposal.filePath);
            }
          }
        } else {
          applyStage = 'runtime';
          writtenContent = await writeAcceptedAgentFile(runtime, proposal.relativePath, acceptedContent, signal);
        }

        if (!scopeIsCurrent()) {
          return 'ignored';
        }

        acceptedContent = writtenContent;

        const artifact = this.#getArtifact(proposal.artifactId);
        applyStage = 'confirmation';

        const confirmed = await confirmAcceptedAgentFile(runtime, proposal.relativePath, writtenContent);

        if (!scopeIsCurrent()) {
          return 'ignored';
        }

        if (!confirmed) {
          throw Object.assign(new Error(), { code: 'AGENT_WRITE_NOT_CONFIRMED' });
        }

        artifact?.runner.skipAction(proposal.actionId);

        if (!fileExistsInEditor) {
          await this.loadRuntimeFiles('.').catch(() => {
            if (scopeIsCurrent()) {
              this.appendWorkspaceLog(workbenchText('workbenchRuntime.patch.refreshSkipped'));
            }
          });
        }

        if (!scopeIsCurrent()) {
          return 'ignored';
        }

        this.#recordConfirmedWrite(
          proposal.artifactId,
          proposal.relativePath,
          freshBeforeWrite ?? null,
          writtenContent,
        );
        confirmerEcritureDeMessage(proposal.messageId, proposal.relativePath, proposal.id);
        this.#agentPatchOriginals.delete(proposal.id);
        this.resetAllFileModifications();
        this.agentPatchProposals.setKey(proposalId, {
          ...proposal,
          proposedContent: acceptedContent,
          conflit: undefined,
          error: undefined,
          status: 'accepted',
          validationDiagnostic: undefined,
          missingImport: undefined,
          updatedAt: new Date().toISOString(),
        });
        this.#syncAgentPatchProposalToServer(proposalId);
        void fileHistoryStore.capture(proposal.filePath, writtenContent, 'agent');
        this.#emitFileApplied(proposal.relativePath, 'agent', {
          artifactId: proposal.artifactId,
          actionId: proposal.actionId,
        });

        if (signal) {
          this.#retireSupersededFailures(proposal);
        }

        this.#dropResolvedAgentPatchLogs(proposal.relativePath);
        this.#retryResolvedMissingImportFailures();
        this.#agentPatchFloodGuard.recordAccepted(proposal.relativePath, patchContentFingerprint(acceptedContent));
        this.#maybeRunDeferredStart(proposal.artifactId);
        this.appendWorkspaceLog(workbenchText('workbenchRuntime.patch.accepted', { file: proposal.relativePath }));

        /*
         * Batch writes already have per-file History. The linked end-of-turn
         * checkpoint replaces the N project-wide snapshots of partial trees.
         */
        if (signal) {
          return 'accepted';
        }

        await this.#createProjectAgentCheckpoint(
          workbenchText('workbenchRuntime.patch.checkpointLabel', { file: proposal.relativePath }),
        ).catch(() => {
          if (scopeIsCurrent()) {
            this.#reportCheckpointFailure();
          }
        });

        return 'accepted';
      } catch (error) {
        if (!scopeIsCurrent()) {
          return 'ignored';
        }

        const diagnostic = describeAgentPatchFailure(error, applyStage);

        const message = workbenchText('workbenchRuntime.patch.failureDetail', {
          stage: workbenchText(diagnostic.stageKey),
          reason: workbenchText(diagnostic.reasonKey),
        });
        this.#getArtifact(proposal.artifactId)?.runner.failAction(proposal.actionId, message);
        this.agentPatchProposals.setKey(proposalId, {
          ...proposal,
          status: 'failed',
          validationDiagnostic: { ...diagnostic, scope: 'file' },
          updatedAt: new Date().toISOString(),
          error: message,
          missingImport:
            error instanceof MissingImportError
              ? { filePath: error.filePath, importSpecifier: error.importSpecifier }
              : undefined,
        });
        this.#syncAgentPatchProposalToServer(proposalId);
        this.#agentPatchFloodGuard.recordFailure(proposal.relativePath);
        this.#maybeRunDeferredStart(proposal.artifactId);
        this.appendWorkspaceLog(
          `${workbenchText('workbenchRuntime.patch.failedLog', { file: proposal.relativePath })} ${message}`,
        );

        return 'failed';
      }
    });
  }

  /**
   * La modification de l'agent ne se combine pas avec ce que l'utilisateur a
   * enregistré. Rien n'est écrit : la version de l'utilisateur reste. La
   * proposition est recalculée CONTRE cette version — la revue montre donc
   * exactement ce que l'accepter changerait — et attend la décision de
   * l'utilisateur, jamais appliquée automatiquement.
   */
  #mettreEnConflit(proposal: AgentPatchProposal, versionUtilisateur: string, versionAgent: string): 'ignored' {
    const message = workbenchText('workbenchRuntime.patch.conflitUtilisateur', { file: proposal.relativePath });

    this.agentPatchProposals.setKey(proposal.id, {
      ...proposal,
      originalContent: versionUtilisateur,
      proposedContent: versionAgent,
      hunks: buildReviewableDiffHunks(proposal.relativePath, versionUtilisateur, versionAgent),
      contenuLu: versionUtilisateur,
      lueA: ++this.#horloge,
      conflit: true,
      status: 'pending',
      error: message,
      updatedAt: new Date().toISOString(),
    });
    this.#agentPatchOriginals.set(proposal.id, versionUtilisateur);
    this.#syncAgentPatchProposalToServer(proposal.id);
    this.actionAlert.set({
      type: 'warning',
      title: workbenchText('workbenchRuntime.patch.conflitUtilisateurTitre'),
      description: message,
      content: message,
      source: 'preview',
    });
    this.appendWorkspaceLog(message);
    this.#maybeRunDeferredStart(proposal.artifactId);

    return 'ignored';
  }

  async acceptAllAgentPatchProposals(proposalIds?: string[], hunkSelections?: Record<string, string[]>) {
    const proposals = this.agentPatchProposals.get();

    const ids = proposalIds?.length
      ? proposalIds
      : Object.values(proposals)
          .filter((proposal) => proposal.status === 'pending')
          .map((proposal) => proposal.id);

    /*
     * Phase 0 #3 — apply patches in topological order so an imported
     * sibling lands before its importer. The pure helper scans imports
     * with a regex and falls back to source order on cycles, so a
     * worst case here is the same one we had before.
     */
    const orderedProposals = topologicallySortFileActions(
      ids.flatMap((id) => {
        const proposal = proposals[id];

        if (!proposal) {
          return [];
        }

        return [{ filePath: proposal.relativePath, content: proposal.proposedContent, id }];
      }),
    );

    const orderedIds = orderedProposals.ordered.map((entry) => entry.id);

    if (orderedProposals.cyclic && orderedProposals.cycleParticipants.length > 0) {
      this.appendWorkspaceLog(
        workbenchText('workbenchRuntime.patch.importCycle', {
          files: orderedProposals.cycleParticipants.join(', '),
        }),
      );
    }

    for (const proposalId of orderedIds) {
      await this.acceptAgentPatchProposal(proposalId, hunkSelections?.[proposalId]);
    }
  }

  /**
   * Revert an already-accepted agent patch through the existing action runner
   * under the same per-file mutex as apply, confirming sanitized runtime bytes. Lets the "Undo" toast button
   * roll back a silent auto-apply without going through the snapshots panel.
   */
  async revertAgentPatchProposal(proposalId: string) {
    const binding = this.#projectStorageBinding;
    const runtime = this.#runtime;
    const scopeIsCurrent = () => binding === this.#projectStorageBinding && runtime === this.#runtime;
    const proposal = this.agentPatchProposals.get()[proposalId];

    if (!proposal || proposal.status !== 'accepted') {
      return;
    }

    const artifact = this.#getArtifact(proposal.artifactId);

    if (!artifact) {
      this.appendWorkspaceLog(workbenchText('workbenchRuntime.patch.revertMissing', { file: proposal.relativePath }));
      return;
    }

    await this.#agentPatchApplyMutex.run(proposal.filePath, async () => {
      if (!scopeIsCurrent()) {
        return;
      }

      const currentReceipt = confirmationCouranteDuChemin(proposal.relativePath);
      const parentMessageId = decoderLane(proposal.messageId)?.messageId ?? proposal.messageId;

      if (
        currentReceipt &&
        (currentReceipt.receiptId !== proposal.id || currentReceipt.messageId !== parentMessageId)
      ) {
        const message = workbenchText('workbenchRuntime.patch.conflitUtilisateur', { file: proposal.relativePath });
        this.appendWorkspaceLog(message);
        toast.warning(message, { toastId: `revert-conflict-${proposal.id}` });

        return;
      }

      try {
        const expectedContent = sanitizeFileContent(proposal.originalContent, proposal.relativePath).sanitized;
        const fileExistsInEditor = Boolean(this.#editorStore.documents.get()[proposal.filePath]);

        if (fileExistsInEditor) {
          this.#editorStore.updateFile(proposal.filePath, proposal.originalContent);
          await this.saveFile(proposal.filePath);

          if (!scopeIsCurrent()) {
            return;
          }
        }

        // Preserve the established runner path and its write protections.
        const revertAction = {
          artifactId: proposal.artifactId,
          messageId: proposal.messageId,
          actionId: `${proposal.actionId}-revert`,
          action: {
            type: 'file' as const,
            filePath: proposal.relativePath,
            content: proposal.originalContent,
          },
        };
        artifact.runner.addAction(revertAction);
        await artifact.runner.runAction(revertAction, false);

        if (!scopeIsCurrent()) {
          return;
        }

        const confirmed = await confirmAcceptedAgentFile(runtime, proposal.relativePath, expectedContent);

        if (!scopeIsCurrent()) {
          return;
        }

        if (!confirmed) {
          throw Object.assign(new Error(), { code: 'AGENT_WRITE_NOT_CONFIRMED' });
        }

        invaliderConfirmationDeMessage(proposal.messageId, proposal.relativePath, proposal.id);
        this.agentPatchProposals.setKey(proposalId, {
          ...proposal,
          status: 'reverted',
          updatedAt: new Date().toISOString(),
        });
        this.#syncAgentPatchProposalToServer(proposalId);
        this.#emitFileApplied(proposal.relativePath, 'agent', {
          artifactId: proposal.artifactId,
          actionId: `${proposal.actionId}-revert`,
        });
        this.appendWorkspaceLog(workbenchText('workbenchRuntime.patch.reverted', { file: proposal.relativePath }));
      } catch {
        if (!scopeIsCurrent()) {
          return;
        }

        this.appendWorkspaceLog(workbenchText('workbenchRuntime.patch.revertFailed', { file: proposal.relativePath }));
      }
    });
  }

  async #createProjectAgentCheckpoint(label: string) {
    if (!this.#projectId) {
      return;
    }

    if (Date.now() < this.#checkpointCooldown) {
      throw this.#checkpointError('CHECKPOINT_RETRY_AFTER');
    }

    const form = new FormData();
    form.set('intent', 'create');
    form.set('label', label);

    const response = await fetch(`/api/projects/${encodeURIComponent(this.#projectId)}/ide-panel/snapshots`, {
      method: 'POST',
      body: form,
      credentials: 'include',
    });

    this.#checkSnapshotResponse(response);
  }

  getDeletedPaths() {
    return this.#filesStore.getDeletedPaths();
  }

  setDeletedPaths(paths: string[]) {
    this.#filesStore.setDeletedPaths(paths);
  }

  /**
   * Lock a file to prevent edits
   * @param filePath Path to the file to lock
   * @returns True if the file was successfully locked
   */
  lockFile(filePath: string) {
    return this.#filesStore.lockFile(filePath);
  }

  /**
   * Lock a folder and all its contents to prevent edits
   * @param folderPath Path to the folder to lock
   * @returns True if the folder was successfully locked
   */
  lockFolder(folderPath: string) {
    return this.#filesStore.lockFolder(folderPath);
  }

  /**
   * Unlock a file to allow edits
   * @param filePath Path to the file to unlock
   * @returns True if the file was successfully unlocked
   */
  unlockFile(filePath: string) {
    return this.#filesStore.unlockFile(filePath);
  }

  /**
   * Unlock a folder and all its contents to allow edits
   * @param folderPath Path to the folder to unlock
   * @returns True if the folder was successfully unlocked
   */
  unlockFolder(folderPath: string) {
    return this.#filesStore.unlockFolder(folderPath);
  }

  /**
   * Check if a file is locked
   * @param filePath Path to the file to check
   * @returns Object with locked status, lock mode, and what caused the lock
   */
  isFileLocked(filePath: string) {
    return this.#filesStore.isFileLocked(filePath);
  }

  /**
   * Check if a folder is locked
   * @param folderPath Path to the folder to check
   * @returns Object with locked status, lock mode, and what caused the lock
   */
  isFolderLocked(folderPath: string) {
    return this.#filesStore.isFolderLocked(folderPath);
  }

  async createFile(filePath: string, content: string | Uint8Array = '') {
    const binding = this.#projectStorageBinding;
    const scope = getCurrentChatId();

    try {
      const success = await this.#filesStore.createFile(filePath, content);

      if (success && binding === this.#projectStorageBinding && scope === getCurrentChatId()) {
        this.#projectStorageSaveVersions.set(filePath, (this.#projectStorageSaveVersions.get(filePath) ?? 0) + 1);

        this.setSelectedFile(filePath);

        /*
         * For empty files, we need to ensure they're not marked as unsaved
         * Only check for empty string, not empty Uint8Array
         */
        if (typeof content === 'string' && content === '') {
          const newUnsavedFiles = new Set(this.unsavedFiles.get());
          newUnsavedFiles.delete(filePath);
          this.unsavedFiles.set(newUnsavedFiles);
        }
      }

      return success;
    } catch (error) {
      console.error('Failed to create file:', error);
      throw error;
    }
  }

  async createFolder(folderPath: string) {
    try {
      return await this.#filesStore.createFolder(folderPath);
    } catch (error) {
      console.error('Failed to create folder:', error);
      throw error;
    }
  }

  async deleteFile(filePath: string) {
    const binding = this.#projectStorageBinding;
    const scope = getCurrentChatId();

    try {
      const success = await this.#filesStore.deleteFile(filePath);

      if (success && binding === this.#projectStorageBinding && scope === getCurrentChatId()) {
        const newUnsavedFiles = new Set(this.unsavedFiles.get());

        if (newUnsavedFiles.has(filePath)) {
          newUnsavedFiles.delete(filePath);
          this.unsavedFiles.set(newUnsavedFiles);
        }

        if (this.selectedFile.get() === filePath) {
          const files = this.files.get();

          let nextFile: string | undefined = undefined;

          for (const [path, dirent] of Object.entries(files)) {
            if (dirent?.type === 'file') {
              nextFile = path;
              break;
            }
          }

          this.setSelectedFile(nextFile);
        }
      }

      return success;
    } catch (error) {
      console.error('Failed to delete file:', error);
      throw error;
    }
  }

  async deleteFolder(folderPath: string) {
    const binding = this.#projectStorageBinding;
    const scope = getCurrentChatId();

    try {
      const success = await this.#filesStore.deleteFolder(folderPath);

      if (success && binding === this.#projectStorageBinding && scope === getCurrentChatId()) {
        const unsavedFiles = this.unsavedFiles.get();
        const newUnsavedFiles = new Set<string>();

        for (const file of unsavedFiles) {
          if (!file.startsWith(folderPath + '/')) {
            newUnsavedFiles.add(file);
          }
        }

        if (newUnsavedFiles.size !== unsavedFiles.size) {
          this.unsavedFiles.set(newUnsavedFiles);
        }

        if (this.selectedFile.get()?.startsWith(folderPath + '/')) {
          const files = this.files.get();

          let nextFile: string | undefined = undefined;

          for (const [path, dirent] of Object.entries(files)) {
            if (dirent?.type === 'file') {
              nextFile = path;
              break;
            }
          }

          this.setSelectedFile(nextFile);
        }
      }

      return success;
    } catch (error) {
      console.error('Failed to delete folder:', error);
      throw error;
    }
  }

  abortAllActions({ manualStop = false }: { manualStop?: boolean } = {}) {
    for (const cancel of this.#checkpointWaiters.values()) {
      cancel(true);
    }

    const cancelled = new Set<string>();

    for (const artifact of Object.values(this.artifacts.get())) {
      artifact.runner.abortAll();

      if (!artifact.batchController || artifact.batchController.signal.aborted) {
        continue;
      }

      artifact.batchController.abort();
      this.#deferredStartArtifacts.delete(artifact.id);
      this.#deferredRefreshArtifacts.delete(artifact.id);
      cancelled.add(artifact.id);
    }

    /*
     * Publish one cancellation even for a large batch. Never discard saved bytes,
     * restored review decisions or a conflict requiring the user's attention.
     */
    const remaining = { ...this.agentPatchProposals.get() };
    const removed: string[] = [];

    let retainedStoppedProposal = false;

    for (const row of Object.values(remaining)) {
      if (!cancelled.has(row.artifactId)) {
        continue;
      }

      /*
       * A complete file in an unfinished turn has already been submitted for review.
       * Keep its draft on manual Stop without applying it or deleting the remote copy.
       */
      const closedDraft =
        manualStop &&
        row.status === 'pending' &&
        row.enFlux === false &&
        !row.tronquee &&
        !row.relueDeLaBase &&
        !row.conflit &&
        this.#getArtifact(row.artifactId)?.closed === false;

      if (closedDraft || (row.status === 'failed' && canRetryAgentPatchAutomatically(row))) {
        remaining[row.id] = { ...row, stopped: true };
        retainedStoppedProposal = true;
        continue;
      }

      if (!['pending', 'applying'].includes(row.status) || row.relueDeLaBase || row.conflit || row.tronquee) {
        continue;
      }

      this.#agentPatchFloodGuard.releaseQueued(row.relativePath, patchContentFingerprint(row.proposedContent));
      this.#agentPatchOriginals.delete(row.id);
      delete remaining[row.id];
      removed.push(row.id);
    }

    if (retainedStoppedProposal || removed.length) {
      this.agentPatchProposals.set(remaining);

      for (const id of removed) {
        this.#syncAgentPatchProposalToServer(id);
      }
    }
  }

  abortStreamingFileActions() {
    Object.values(this.artifacts.get()).forEach((artifact) => artifact.runner.abortStreamingFileActions());
  }

  /** Preserve final writes already queued by the parser; never clean up a newer turn/project. */
  finishStreamingFileActions(messageId: string) {
    const runtime = this.#runtime;
    const binding = this.#projectStorageBinding;
    const projectId = this.#projectId;

    const runners = Object.values(this.artifacts.get())
      .filter((artifact) => {
        const owner = artifact.messageId;

        return owner === messageId || (owner && decoderLane(owner)?.messageId === messageId);
      })
      .map((artifact) => artifact.runner);

    this.addToExecutionQueue(async () => {
      if (this.#runtime !== runtime || this.#projectStorageBinding !== binding || this.#projectId !== projectId) {
        return;
      }

      runners.forEach((runner) => runner.abortStreamingFileActions());
      this.#parsedTurns.add(messageId);
      this.#checkpointProgress(messageId);
    });
  }

  /**
   * Autorise la réécriture des fichiers INTERROMPUS de ce message, pour le
   * rattrapage à la reprise : la réponse complète revient du serveur, le
   * parseur la rejoue, et chaque fichier que la coupure avait laissé annulé
   * est écrit avec son contenu complet.
   *
   * Réservé à un message dont le flux s'est terminé ANORMALEMENT. Un Arrêt
   * volontaire n'appelle jamais ceci : ce que l'utilisateur a arrêté reste
   * arrêté.
   */
  autoriserLaReprise(messageId: string) {
    this.#messagesRattrapes.add(messageId);

    for (const artifact of Object.values(this.artifacts.get())) {
      if (artifact.messageId === messageId && artifact.batchController?.signal.aborted) {
        this.artifacts.setKey(artifact.id, {
          ...artifact,
          closed: false,
          collectingBatch: true,
          batchController: new AbortController(),
        });
      }
    }
  }

  setReloadedMessages(messages: string[]) {
    this.#reloadedMessages.remplacer(messages);
  }

  /**
   * BUG-QA0929-REOUVERTURE-REJOUE — le fil relu depuis le SERVEUR. Tenu à part :
   * `setReloadedMessages` (appelé avant chaque passe du parseur avec le cache
   * local, vide sur un appareil neuf) ne doit pas l'effacer, sinon les écritures
   * historiques de l'agent sont rejouées par-dessus le travail de l'utilisateur.
   */
  /**
   * LE TOUR QUE CE NAVIGATEUR A VU PARTIR ET PAS FINIR.
   *
   * Mesuré le 2026-10-01 : connexion perdue, onglet fermé, le serveur va au
   * bout ; à la réouverture, le message relu est protégé contre le rejeu
   * (BUG-QA0929) et ses fichiers ne sont jamais écrits — le projet reste à
   * moitié construit. Pour CE message seulement (et ses sous-agents), les
   * fichiers deviennent des propositions EN REVUE (`relueDeLaBase` : jamais
   * appliquées automatiquement, l'utilisateur a pu travailler ailleurs
   * entre-temps), et les commandes ne sont pas relancées.
   */
  reprendreLeTourInterrompu(messageId: string, conversationId?: string) {
    this.#toursInterrompusARevoir.set(messageId, conversationId);
  }

  markHydratedMessages(messages: string[]) {
    this.#reloadedMessages.marquerHydrates(messages);
  }

  async #readFileSourceVersion(projectId: string) {
    const controller = new AbortController();
    const deadline = setTimeout(() => controller.abort(), 4000);

    try {
      const response = await fetch('/api/projects/' + encodeURIComponent(projectId) + '/ide-state', {
        credentials: 'include',
        cache: 'no-store',
        signal: controller.signal,
      });

      if (!response.ok) {
        return undefined;
      }

      const { ideState } = (await response.json()) as { ideState?: { version?: number } };

      return Number.isSafeInteger(ideState?.version) ? Number(ideState!.version) : undefined;
    } catch {
      return undefined;
    } finally {
      clearTimeout(deadline);
    }
  }

  addArtifact({ messageId, title, id, type }: ArtifactCallbackData, { batchReview = false } = {}) {
    if (this.agentPatchReviewRequired.get() && !this.#reloadedMessages.contient(messageId)) {
      observerEcrituresDeMessage(messageId);
    }

    const artifact = this.#getArtifact(id);

    if (artifact) {
      return;
    }

    if (!this.artifactIdList.includes(id)) {
      this.artifactIdList.push(id);
    }

    this.artifacts.setKey(id, {
      id,
      messageId,
      title,
      closed: false,
      collectingBatch: batchReview,
      batchController: batchReview && this.agentPatchReviewRequired.get() ? new AbortController() : undefined,
      type,
      sourceVersion:
        this.#projectId && !this.#reloadedMessages.contient(messageId)
          ? (this.#lectureDeLAgent?.sourceVersion ?? this.#readFileSourceVersion(this.#projectId))
          : undefined,
      confirmedWrites: new Map(),
      runner: new ActionRunner(
        this.#runtime,
        () => this.boltTerminal,
        (alert) => {
          if (this.#reloadedMessages.contient(messageId)) {
            return;
          }

          this.actionAlert.set(alert);
        },
        (alert) => {
          if (this.#reloadedMessages.contient(messageId)) {
            return;
          }

          this.supabaseAlert.set(alert);
        },
        (alert) => {
          if (this.#reloadedMessages.contient(messageId)) {
            return;
          }

          this.deployAlert.set(alert);
        },

        /*
         * Unify the dev-server launch: the AI's `start` action delegates here
         * instead of typing `npm run dev` into an untracked jsh PTY, so the dev
         * server is launched ONCE, through the tracked + install-aware
         * startPreviewServer/streamCommand path (which /processes sees and the
         * conflict-heal can reap). Normal (non-forced) start so it dedups against
         * the client's own auto-run rather than double-launching.
         */
        () => this.startPreviewServer(),

        // Capture the artifact's project now; late repairs must never follow a project switch.
        this.#projectId,
      ),
    });
  }

  #recordConfirmedWrite(artifactId: string, path: string, previous: string | null, content: string) {
    const artifact = this.#getArtifact(artifactId);

    if (artifact?.batchController) {
      this.#savedBatches.delete(artifact.batchController);
    }

    const writes = artifact?.confirmedWrites;
    const first = writes?.get(path);
    writes?.set(path, { previous: first ? first.previous : previous, content });
  }

  updateArtifact(
    { artifactId, messageId, fermetureDeSecours }: ArtifactCallbackData,
    state: Partial<ArtifactUpdateState>,
  ) {
    if (!artifactId) {
      return;
    }

    const artifact = this.#getArtifact(artifactId);

    if (!artifact) {
      return;
    }

    const wasClosed = artifact.closed;
    this.artifacts.setKey(artifactId, { ...artifact, ...state });

    if (state.closed && !wasClosed) {
      /*
       * BUG-QA1001-RETOUR-PERD-LES-MODIFICATIONS : un artefact REJOUÉ à la
       * réouverture n'a rien écrit (ses actions sont sautées). L'enregistrer
       * remplaçait la copie serveur par la version de l'agent, 10 réouvertures
       * sur 10. Seul un message rattrapé après une coupure a de vrais fichiers
       * neufs à enregistrer.
       */
      const enregistrer = !this.#reloadedMessages.contient(messageId) || this.#messagesRattrapes.has(messageId);

      const recovering = this.#toursInterrompusARevoir.has(decoderLane(messageId)?.messageId ?? messageId);
      const restoration = recovering ? this.#proposalHydration : undefined;
      const scopeIsCurrent = this.captureRuntimeScope();

      this.addToExecutionQueue(async () => {
        // No recovered files were admitted if their saved review state could not be read.
        if (restoration && (!(await restoration.result) || !scopeIsCurrent())) {
          return;
        }

        await artifact.runner.waitForIdle();

        if (artifact.batchController?.signal.aborted || !scopeIsCurrent()) {
          return;
        }

        await this.#validatePendingAgentPatchProposalsForArtifact(artifactId);

        if (artifact.batchController?.signal.aborted || !scopeIsCurrent()) {
          return;
        }

        const current = this.#getArtifact(artifactId);

        if (current?.collectingBatch) {
          this.artifacts.setKey(artifactId, { ...current, collectingBatch: false });

          if (this.#hasOpenAgentPatchProposalsForArtifact(artifactId) || this.#deferredStartArtifacts.has(artifactId)) {
            /*
             * Arm persistence before publishing the batch. An empty pre-apply
             * snapshot cannot confirm the generated files or authorize start.
             */
            this.#deferredRefreshArtifacts.set(artifactId, {
              enregistrer,
              interrupted: fermetureDeSecours || recovering,
            });

            const batch = { ...this.agentPatchProposals.get() };

            for (const proposal of Object.values(batch)) {
              if (proposal.artifactId === artifactId && proposal.awaitingBatch) {
                batch[proposal.id] = { ...proposal, awaitingBatch: false };
              }
            }

            this.agentPatchProposals.set(batch);
            this.#maybeRunDeferredStart(artifactId);

            return;
          }
        }

        await this.#refreshPreviewAfterArtifactClose(artifactId, {
          enregistrer,
          interrupted: fermetureDeSecours || recovering,
        });
      });
    }
  }
  addAction(data: ActionCallbackData) {
    // this._addAction(data);

    this.addToExecutionQueue(() => this._addAction(data));
  }
  async _addAction(data: ActionCallbackData) {
    const { artifactId } = data;

    const artifact = this.#getArtifact(artifactId);

    if (!artifact) {
      unreachable('Artifact not found');
    }

    if (!artifact.batchController?.signal.aborted) {
      artifact.runner.addAction(data);
    }
  }

  runAction(data: ActionCallbackData, isStreaming: boolean = false) {
    if (isStreaming) {
      this.actionStreamSampler(data, isStreaming);
    } else {
      this.addToExecutionQueue(() => this._runAction(data, isStreaming));
    }
  }
  async _runAction(data: ActionCallbackData, isStreaming: boolean = false) {
    const { artifactId } = data;

    const artifact = this.#getArtifact(artifactId);

    if (!artifact) {
      unreachable('Artifact not found');
    }

    /*
     * Rattrapage : la fermeture NON streamée d'un fichier que la coupure avait
     * annulé le réarme, et il est réécrit avec le contenu complet. Le passage
     * streamé ne réarme rien — on ne repeint pas l'éditeur morceau par morceau
     * avec un texte déjà connu.
     */
    if (artifact.batchController?.signal.aborted) {
      return;
    }

    const action = actionApresReprise(artifact.runner, data, isStreaming, this.#messagesRattrapes.has(data.messageId));

    if (!action || action.executed) {
      return;
    }

    /*
     * LE TOUR INTERROMPU, REPRIS À LA RÉOUVERTURE (voir `reprendreLeTourInterrompu`).
     * Ses fichiers passent par le chemin normal — un `diff` doit être résolu —
     * mais finissent EN REVUE ; ses commandes ne sont pas relancées.
     */
    const aRevoir = this.#toursInterrompusARevoir.has(decoderLane(data.messageId)?.messageId ?? data.messageId);

    if (aRevoir && data.action.type !== 'file' && data.action.type !== 'diff') {
      artifact.runner.skipAction(data.actionId);
      return;
    }

    if (aRevoir && !isStreaming && this.#proposalHydration) {
      const scopeIsCurrent = this.captureRuntimeScope();
      const restored = await this.#proposalHydration.result;

      if (!restored || !scopeIsCurrent()) {
        action.abort();
        return;
      }
    }

    if (!aRevoir && this.#reloadedMessages.contient(data.messageId)) {
      if (data.action.type === 'shell') {
        artifact.runner.restoreShellOutcome(data.actionId);
      } else {
        artifact.runner.skipAction(data.actionId);
      }

      return;
    }

    if (data.action.type === 'diff') {
      /*
       * Anchored diff edit. This is the EARLIEST seam common to BOTH the review
       * proposal and the auto-apply write: resolve the diff into the full applied
       * file content ONCE here, then substitute the exact equivalent of a
       * `type="file"` action so the entire file pipeline below runs unchanged —
       * the review proposal (built via buildReviewableDiffHunks) and the direct
       * write (sanitize / self-repair / writeFile / project-doctor reconcile)
       * both operate on the applied FULL content, never the raw blocks.
       */
      if (isStreaming) {
        // A partial search/replace payload is unparseable — render nothing, never apply.
        return;
      }

      const resolution = await artifact.runner.resolveDiffAction(data.action);

      if (!resolution.ok) {
        /*
         * Auto full-file re-emit recovery BEFORE surfacing a user-facing error.
         * This interception seam resolves diffs itself, so the runner's own
         * #runDiffAction fallback never runs — wire the SAME recovery here (a
         * drifted anchor / malformed block asks the model to re-emit the COMPLETE
         * file, then normalizes onto the file pipeline below). Only with an existing
         * base file; `missing-file` has nothing to repair. Purely additive on an
         * already-failing branch: on failure it falls through to the strict alert,
         * so it can never regress a working apply. Stop cancels via abortSignal.
         */
        const recovered =
          (resolution.kind === 'apply-failed' || resolution.kind === 'malformed') &&
          typeof resolution.original === 'string'
            ? await artifact.runner.recoverDiffViaFullFileReemit(
                data.action.filePath,
                resolution.original,
                data.action.content,
                action.abortSignal,
              )
            : null;

        if (recovered == null) {
          /*
           * STRICT fail-safe: the base file is left byte-unchanged. Surface the
           * failure and ask the model for a full-file re-emission; write nothing.
           */
          this.actionAlert.set({
            type: 'warning',
            title: workbenchText('workbenchRuntime.diff.title'),
            description: workbenchText('workbenchRuntime.diff.description'),
            content: workbenchText('workbenchRuntime.diff.description'),
            source: 'preview',
          });
          this.appendWorkspaceLog(workbenchText('workbenchRuntime.diff.log'));
          artifact.runner.skipAction(data.actionId);

          return;
        }

        // Recovered: substitute the re-emitted FULL file and continue the pipeline.
        data = {
          ...data,
          action: {
            type: 'file',
            filePath: data.action.filePath,
            content: recovered,
          },
        };
      } else {
        data = {
          ...data,
          action: {
            type: 'file',
            filePath: data.action.filePath,
            content: resolution.content,
          },
        };
      }
    }

    if (data.action.type === 'file') {
      const existingProposal = this.agentPatchProposals.get()[`${data.artifactId}:${data.actionId}`];

      if (this.agentPatchReviewRequired.get() || aRevoir || data.fermetureDeSecours || existingProposal) {
        if (artifact.batchController?.signal.aborted) {
          return;
        }

        this.#queueAgentPatchProposal(data, isStreaming, aRevoir);

        /*
         * Une fermeture par le FILET (écriture interrompue en route) n'est pas une
         * vraie fin : marquer l'action exécutée ferait jeter la vraie fermeture
         * que le rattrapage à la reprise apporte avec le contenu complet. L'action
         * reste ouverte ; la proposition, marquée tronquée, attend dans la file.
         */
        if (!isStreaming && !data.fermetureDeSecours) {
          const queued = this.agentPatchProposals.get()[`${data.artifactId}:${data.actionId}`];

          if (artifact.batchController && queued?.status === 'pending') {
            artifact.runner.deferFileWrite(data.actionId);
          } else {
            artifact.runner.skipAction(data.actionId);
          }
        }

        return;
      }

      const writeRuntime = this.#runtime;
      const writeBinding = this.#projectStorageBinding;
      const writeProject = this.#projectId;

      const writeScopeIsCurrent = () =>
        this.#runtime === writeRuntime &&
        this.#projectStorageBinding === writeBinding &&
        this.#projectId === writeProject;

      await this.#createAutomaticSnapshotBeforeLargeAiChange(data);

      if (!writeScopeIsCurrent()) {
        return;
      }

      const fullPath = path.join(this.#runtime.workdir, data.action.filePath);

      /*
       * For scoped locks, we would need to implement diff checking here
       * to determine if the AI is modifying existing code or just adding new code
       * This is a more complex feature that would be implemented in a future update
       */

      if (this.selectedFile.value !== fullPath) {
        this.setSelectedFile(fullPath);
      }

      if (this.currentView.value !== 'code') {
        this.currentView.set('code');
      }

      if (isStreaming) {
        /*
         * Don't stomp the editor buffer of a file the user is actively editing:
         * if the target has unsaved edits or is locked, preserve the user's
         * work and surface a one-time conflict alert instead of silently
         * overwriting it with the streamed AI content.
         */
        const streamingFilePath = data.action.filePath;

        const hasConflict = () => {
          const hasUnsavedEdits = this.unsavedFiles.get().has(fullPath);
          const lockState = this.isFileLocked(fullPath);

          if (hasUnsavedEdits || lockState.locked) {
            const conflictTitle = workbenchText('workbenchRuntime.write.conflictTitle');

            if (this.actionAlert.value?.title !== conflictTitle) {
              this.actionAlert.set({
                type: 'warning',
                title: conflictTitle,
                description: workbenchText('workbenchRuntime.write.conflictDescription', {
                  file: streamingFilePath,
                }),
                content: '',
                source: 'preview',
              });
            }

            return true;
          }

          return false;
        };

        if (hasConflict()) {
          return;
        }

        // Keep the action's streaming state and cancellation semantics, without writing files.
        await artifact.runner.runAction(data, true);

        if (!writeScopeIsCurrent() || action.abortSignal.aborted || hasConflict()) {
          return;
        }

        const doc = this.#editorStore.documents.get()[fullPath];

        // New files are visible in the editor without persisting partial source.
        if (!doc) {
          this.#editorStore.documents.setKey(fullPath, {
            filePath: fullPath,
            value: data.action.content,
            isBinary: false,
          });
        } else {
          this.#editorStore.updateFile(fullPath, data.action.content);
        }

        return;
      }

      /*
       * Enforce file locks on the authoritative (non-streaming) write too. The
       * streaming branch above blocks the live preview, but the final on-disk
       * write is dispatched a second time with isStreaming=false; without this
       * guard a locked file would be silently overwritten on disk, destroying
       * the user's protected content and defeating the lock feature entirely.
       */
      const nonStreamingLockState = this.isFileLocked(fullPath);

      if (nonStreamingLockState.locked) {
        const message = workbenchText('workbenchRuntime.write.locked', { file: data.action.filePath });
        this.actionAlert.set({
          type: 'warning',
          title: workbenchText('workbenchRuntime.write.blockedTitle'),
          description: message,
          content: message,
          source: 'preview',
        });
        this.appendWorkspaceLog(workbenchText('workbenchRuntime.write.blockedLog', { file: data.action.filePath }));
        artifact.runner.skipAction(data.actionId);

        return;
      }

      const previous = this.#filesStore.getFile(fullPath)?.content ?? null;

      let confirmedContent: string | undefined;
      await artifact.runner.runAction(data, false, (content) => {
        confirmedContent = content;
      });

      const writeReceipt = artifact.runner.consumeConfirmedFileWrite?.(data.actionId);

      if (!writeScopeIsCurrent()) {
        return;
      }

      const completedAction = artifact.runner.actions.get()[data.actionId];

      if (completedAction?.status === 'failed') {
        const message = workbenchText('workbenchRuntime.write.failed', { file: data.action.filePath });

        this.actionAlert.set({
          type: 'error',
          title: workbenchText('workbenchRuntime.write.blockedTitle'),
          description: message,
          content: message,
          source: 'preview',
        });
        this.appendWorkspaceLog(workbenchText('workbenchRuntime.write.blockedLog', { file: data.action.filePath }));

        return;
      }

      /*
       * BUG-AGENT-002 — fail-closed status. "Terminé" used to be declared from
       * the parser alone: the action was ticked complete whether or not the
       * bytes ever reached the runtime pod. That is exactly how a run reported
       * "Terminé 100 %" on 20 files while `src/main.tsx` was absent from the
       * pod and the preview stayed blank.
       *
       * Read the file back instead of trusting the write. Only presence and
       * readability are asserted, NOT byte equality: the write path legitimately
       * rewrites the payload (content sanitizer, self-repair loop), so comparing
       * against `data.action.content` would cry wolf on every repaired file.
       */
      /*
       * Le chemin est capturé AVANT la closure : dans `() => …`, TypeScript perd
       * le rétrécissement de `data.action` vers une action de fichier, puisque
       * l'appel est différé.
       */
      const cheminEcrit = data.action.filePath;
      const confirmation = await confirmWriteWithinDeadline(() => writeRuntime.readFile(cheminEcrit));

      if (!writeScopeIsCurrent()) {
        return;
      }

      if (confirmation !== 'confirmed') {
        const message =
          confirmation === 'timeout'
            ? workbenchText('workbenchRuntime.write.notConfirmed', {
                file: data.action.filePath,
                seconds: Math.round(WRITE_CONFIRMATION_TIMEOUT_MS / 1000),
              })
            : workbenchText('workbenchRuntime.write.failed', { file: data.action.filePath });

        artifact.runner.failAction(data.actionId, message);
        this.actionAlert.set({
          type: 'error',
          title: workbenchText('workbenchRuntime.write.blockedTitle'),
          description: message,
          content: message,
          source: 'preview',
        });
        this.appendWorkspaceLog(workbenchText('workbenchRuntime.write.blockedLog', { file: data.action.filePath }));

        return;
      }

      await this.loadRuntimeFiles('.').catch(() => {
        this.appendWorkspaceLog(workbenchText('workbenchRuntime.write.refreshSkipped'));
      });

      if (!writeScopeIsCurrent()) {
        return;
      }

      if (
        writeReceipt &&
        writeReceipt.runtime === writeRuntime &&
        !writeReceipt.abortSignal.aborted &&
        !data.fermetureDeSecours &&
        completedAction?.status === 'complete' &&
        writeScopeIsCurrent()
      ) {
        if (confirmedContent !== undefined) {
          this.#recordConfirmedWrite(data.artifactId, writeReceipt.filePath, previous, confirmedContent);
        }

        confirmerEcritureDeMessage(data.messageId, writeReceipt.filePath, `${data.artifactId}:${data.actionId}`);
      }

      const writtenFile = this.#filesStore.getFile(fullPath);
      this.#editorStore.updateFile(fullPath, writtenFile?.content ?? data.action.content);
      this.resetAllFileModifications();
      this.#emitFileApplied(data.action.filePath, 'agent', {
        artifactId: data.artifactId,
        actionId: data.actionId,
      });
      this.#retryResolvedMissingImportFailures();
    } else {
      if (
        this.agentPatchReviewRequired.get() &&
        (this.#hasOpenAgentPatchProposalsForArtifact(artifactId) ||
          (artifact.collectingBatch && data.action.type === 'start'))
      ) {
        /*
         * A skipped `start` is remembered and re-dispatched once the review
         * queue drains. skipAction marks the action "complete", so without this
         * the UI showed "Start application — Done" while `npm run dev` never
         * ran and the preview stayed on `preview.proxy.unreachable` (live
         * incident 24/08 — see BUG-SELFREPAIR-RUNAWAY-LOOP-001).
         */
        if (data.action.type === 'start') {
          const actions = this.#deferredStartArtifacts.get(artifactId) ?? new Set<string>();
          actions.add(data.actionId);
          this.#deferredStartArtifacts.set(artifactId, actions);
          artifact.runner.deferStart(data.actionId);
        } else {
          artifact.runner.skipAction(data.actionId, workbenchText('workbenchRuntime.write.commandReviewPending'));
        }

        this.appendWorkspaceLog(workbenchText('workbenchRuntime.write.commandReviewPending'));

        return;
      }

      await artifact.runner.runAction(data);
    }
  }

  #hasOpenAgentPatchProposalsForArtifact(artifactId: string) {
    const proposals = Object.values(this.agentPatchProposals.get());

    return proposals.some(
      (proposal) => proposal.artifactId === artifactId && !isTerminalAgentPatchStatus(proposal.status),
    );
  }

  #workspaceImportValidationFiles() {
    const files = new Map<string, string>();

    for (const [filePath, file] of Object.entries(this.#filesStore.files.get())) {
      if (file?.type === 'file' && !file.isBinary) {
        files.set(this.#relativeWorkbenchPath(filePath), file.content);
      }
    }

    for (const [filePath, document] of Object.entries(this.#editorStore.documents.get())) {
      if (!document.isBinary) {
        files.set(this.#relativeWorkbenchPath(filePath), document.value);
      }
    }

    return files;
  }

  #relativeWorkbenchPath(filePath: string) {
    return filePath.replaceAll('\\', '/').replace(this.#runtime.workdir, '').replace(/^\/+/, '');
  }

  #agentPatchValidationFiles(artifactId: string, currentFile?: GeneratedFile) {
    const files = this.#workspaceImportValidationFiles();

    for (const proposal of Object.values(this.agentPatchProposals.get())) {
      if (proposal.artifactId !== artifactId) {
        continue;
      }

      if (proposal.status === 'rejected' || proposal.status === 'failed' || proposal.status === 'reverted') {
        continue;
      }

      files.set(this.#relativeWorkbenchPath(proposal.relativePath), proposal.proposedContent);
    }

    if (currentFile) {
      files.set(this.#relativeWorkbenchPath(currentFile.path), currentFile.content);
    }

    return files;
  }

  async #validateAgentPatchProposal(proposal: AgentPatchProposal, proposedContent: string) {
    const generatedFile = {
      path: proposal.relativePath,
      content: proposedContent,
    };

    await validateGeneratedFile(generatedFile, this.#agentPatchValidationFiles(proposal.artifactId, generatedFile));
  }

  async #validatePendingAgentPatchProposalsForArtifact(artifactId: string) {
    const proposals = Object.values(this.agentPatchProposals.get()).filter(
      (proposal) => proposal.artifactId === artifactId && proposal.status === 'pending',
    );

    if (!proposals.length) {
      return;
    }

    const validationFiles = this.#workspaceImportValidationFiles();

    for (const proposal of proposals) {
      validationFiles.set(this.#relativeWorkbenchPath(proposal.relativePath), proposal.proposedContent);
    }

    const scopeIsCurrent = this.captureRuntimeScope();

    try {
      await validateGeneratedFiles(
        proposals.map((proposal) => ({
          path: proposal.relativePath,
          content: proposal.proposedContent,
        })),
        validationFiles,
      );
    } catch (error) {
      if (!scopeIsCurrent()) {
        return;
      }

      const diagnostic = describeAgentPatchFailure(error, 'validation');

      const message = workbenchText('workbenchRuntime.patch.failureDetail', {
        stage: workbenchText(diagnostic.stageKey),
        reason: workbenchText(diagnostic.reasonKey),
      });
      const matches =
        error instanceof GeneratedFileJsonError ||
        error instanceof GeneratedFileSyntaxError ||
        error instanceof MissingImportError
          ? proposals.filter((p) => this.#relativeWorkbenchPath(p.relativePath) === error.filePath)
          : [];

      const failed = matches.length === 1 ? matches[0] : undefined;

      if (failed) {
        if (this.agentPatchProposals.get()[failed.id] !== failed) {
          return;
        }

        this.#getArtifact(artifactId)?.runner.failAction(failed.actionId, message);
        this.agentPatchProposals.setKey(failed.id, {
          ...failed,
          status: 'failed',
          updatedAt: new Date().toISOString(),
          error: message,
          validationDiagnostic: { ...diagnostic, scope: 'file' },
          missingImport:
            error instanceof MissingImportError
              ? { filePath: error.filePath, importSpecifier: error.importSpecifier }
              : undefined,
        });
        this.#syncAgentPatchProposalToServer(failed.id);
        this.appendWorkspaceLog(message);
      } else {
        const batchMessage = workbenchText('workbenchRuntime.validation.batchUnconfirmed');
        const pending = proposals.filter((p) => this.agentPatchProposals.get()[p.id] === p);

        if (!pending.length) {
          return;
        }

        for (const proposal of pending) {
          this.agentPatchProposals.setKey(proposal.id, {
            ...proposal,
            validationDiagnostic: { ...diagnostic, scope: 'batch' },
          });
        }

        this.actionAlert.set({
          type: 'error',
          title: batchMessage,
          description: workbenchText(diagnostic.reasonKey),
          content: workbenchText(diagnostic.reasonKey),
          source: 'preview',
        });
        this.appendWorkspaceLog(batchMessage);
      }
    }

    this.#maybeRunDeferredStart(artifactId);
  }

  #queueAgentPatchProposal(data: ActionCallbackData, isStreaming: boolean, aRevoir = false) {
    if (data.action.type !== 'file') {
      return;
    }

    /* Le tour repris ne propose que sa fermeture, et rien pour un fichier déjà identique. */
    if (aRevoir) {
      try {
        if (this.#wasProcessed(data)) {
          return;
        }
      } catch {
        // The server queue and current file are still checked below.
      }

      const actuel = this.#filesStore.getFile(path.join(this.#runtime.workdir, data.action.filePath));

      const restored = this.agentPatchProposals.get()[`${data.artifactId}:${data.actionId}`];

      const alreadySaved =
        restored?.relueDeLaBase &&
        restored.relativePath === data.action.filePath &&
        restored.proposedContent === data.action.content;

      if (isStreaming || alreadySaved || (actuel?.type === 'file' && actuel.content === data.action.content)) {
        return;
      }
    }

    observerEcrituresDeMessage(data.messageId);

    /*
     * BUG-SELFREPAIR-RUNAWAY-LOOP-001 — admission control BEFORE a proposal is
     * created. A re-emitted action with byte-identical content (fresh actionId,
     * same bytes — the measured ×90 duplicate storm) must not spawn yet another
     * pending proposal for the auto-applier to accept; and a file that keeps
     * being re-patched without converging must stop cleanly and escalate
     * instead of looping. The caller (`_runAction`) already skips the action
     * for the non-streaming close, so returning here is a clean no-op.
     */
    const fingerprint = patchContentFingerprint(data.action.content);

    if (!isStreaming && !data.fermetureDeSecours && this.#getArtifact(data.artifactId)?.batchController) {
      const relativePath = data.action.filePath;

      const previous = Object.values(this.agentPatchProposals.get())
        .reverse()
        .find((row) => row.relativePath === relativePath && !row.enFlux);

      if (
        previous &&
        previous.messageId !== data.messageId &&
        previous.proposedContent === data.action.content &&
        canSupersedeFailedAgentPatch(previous)
      ) {
        this.#agentPatchFloodGuard.releaseQueued(relativePath, fingerprint);
      }
    }

    /*
     * Only the authoritative non-streaming close COUNTS toward the bounds: a
     * streamed file arrives as dozens of partial chunks (measured: 55 writes
     * for one file), and counting those would exhaust the per-file budget on a
     * single legitimate generation. Streaming uses the non-counting probe so a
     * halted path still stops updating and identical bytes are still skipped.
     */
    const admission =
      isStreaming || data.fermetureDeSecours
        ? this.#agentPatchFloodGuard.probe(data.action.filePath, fingerprint)
        : this.#agentPatchFloodGuard.admit(data.action.filePath, fingerprint);

    if (admission.kind === 'skip-identical') {
      if (!isStreaming && !this.#agentPatchSkipLogged.has(data.action.filePath)) {
        this.#agentPatchSkipLogged.add(data.action.filePath);
        this.appendWorkspaceLog(
          workbenchText('workbenchRuntime.patch.duplicateSkippedLog', { file: data.action.filePath }),
        );
      }

      this.#maybeRunDeferredStart(data.artifactId);

      return;
    }

    if (admission.kind === 'halt') {
      this.#escalateAgentPatchHalt(data.action.filePath, data.artifactId, admission);
      return;
    }

    const fullPath = path.join(this.#runtime.workdir, data.action.filePath);
    const existingFile = this.#filesStore.getFile(fullPath);
    const existingDocument = this.#editorStore.documents.get()[fullPath];

    // Action IDs restart at zero for every artifact.
    const proposalId = `${data.artifactId}:${data.actionId}`;

    const originalContent =
      this.#agentPatchOriginals.get(proposalId) ??
      (existingFile?.type === 'file' ? existingFile.content : undefined) ??
      existingDocument?.value ??
      '';

    this.#agentPatchOriginals.set(proposalId, originalContent);

    const previousProposal = this.agentPatchProposals.get()[`${data.artifactId}:${data.actionId}`];
    const lu = this.#lectureDeLAgent?.fichiers[fullPath];
    const contenuLu = previousProposal?.contenuLu ?? (lu?.type === 'file' ? lu.content : undefined);
    const lueA = previousProposal?.lueA ?? this.#lectureDeLAgent?.instant ?? this.#horloge;

    const now = new Date().toISOString();
    const previous = this.agentPatchProposals.get()[proposalId];
    const hunks = buildReviewableDiffHunks(data.action.filePath, originalContent, data.action.content);

    this.agentPatchProposals.setKey(proposalId, {
      id: proposalId,
      artifactId: data.artifactId,
      messageId: data.messageId,
      actionId: data.actionId,
      filePath: fullPath,
      relativePath: data.action.filePath,
      originalContent,
      proposedContent: data.action.content,
      hunks,
      status: previous?.status === 'accepted' || previous?.status === 'rejected' ? previous.status : 'pending',
      createdAt: previous?.createdAt ?? now,
      updatedAt: now,
      enFlux: isStreaming,
      awaitingBatch: this.#getArtifact(data.artifactId)?.collectingBatch,
      tronquee: !isStreaming && data.fermetureDeSecours === true,
      contenuLu,
      lueA,
      ...(aRevoir ? { relueDeLaBase: true } : {}),
    });
    this.#syncAgentPatchProposalToServer(proposalId);

    if (this.selectedFile.value !== fullPath) {
      this.setSelectedFile(fullPath);
    }

    if (this.currentView.value !== 'diff') {
      this.currentView.set('diff');
    }

    if (!isStreaming) {
      this.appendWorkspaceLog(
        workbenchText('workbenchRuntime.validation.waitingForReview', { file: data.action.filePath }),
      );
    }
  }

  /**
   * A patch-flood bound was hit: stop cleanly and escalate. Any still-open
   * proposal for the path is failed (so the review queue drains and skipped
   * commands can unblock), one workspace-log line + one alert are surfaced per
   * scope/path, and the deferred start is given a chance to run.
   */
  #escalateAgentPatchHalt(
    relativePath: string,
    artifactId: string,
    admission: Extract<PatchAdmission, { kind: 'halt' }>,
  ) {
    const values = { file: relativePath, attempts: admission.attempts, limit: admission.limit };
    const alertKey = admission.scope === 'global' ? 'global' : `file:${relativePath}`;

    for (const proposal of Object.values(this.agentPatchProposals.get())) {
      if (proposal.relativePath !== relativePath || isTerminalAgentPatchStatus(proposal.status)) {
        continue;
      }

      const artifact = this.#getArtifact(proposal.artifactId);

      artifact?.runner.skipAction(proposal.actionId);
      this.agentPatchProposals.setKey(proposal.id, {
        ...proposal,
        status: 'failed',
        updatedAt: new Date().toISOString(),
        error: workbenchText(
          admission.scope === 'global' ? 'workbenchRuntime.patch.haltGlobal' : 'workbenchRuntime.patch.haltFile',
          values,
        ),
      });
      this.#syncAgentPatchProposalToServer(proposal.id);
    }

    if (!this.#agentPatchHaltAlerted.has(alertKey)) {
      this.#agentPatchHaltAlerted.add(alertKey);

      const description = workbenchText(
        admission.scope === 'global' ? 'workbenchRuntime.patch.haltGlobal' : 'workbenchRuntime.patch.haltFile',
        values,
      );

      this.appendWorkspaceLog(
        workbenchText(
          admission.scope === 'global' ? 'workbenchRuntime.patch.haltGlobalLog' : 'workbenchRuntime.patch.haltFileLog',
          values,
        ),
      );
      this.actionAlert.set({
        type: 'error',
        title: workbenchText('workbenchRuntime.patch.haltTitle'),
        description,
        content: description,
        source: 'preview',
      });
    }

    this.#maybeRunDeferredStart(artifactId);
  }

  /**
   * Launch the tracked dev-server start that was skipped while the artifact's
   * review queue was open. Runs at most once per artifact and only when no
   * proposal for the artifact is still pending, applying or failed.
   * A failed proposal remains blocking until it is accepted successfully or
   * explicitly rejected; a failed write is not a decision to omit that file.
   * startPreviewServer itself is guarded/idempotent (in-flight promise +
   * reattach short-circuit).
   */
  #maybeRunDeferredStart(artifactId: string) {
    if (!this.#deferredStartArtifacts.has(artifactId) && !this.#deferredRefreshArtifacts.has(artifactId)) {
      return;
    }

    const stillBlocking = Object.values(this.agentPatchProposals.get()).some(
      (proposal) =>
        proposal.artifactId === artifactId &&
        (proposal.status === 'pending' || proposal.status === 'applying' || proposal.status === 'failed'),
    );

    if (stillBlocking || this.#getArtifact(artifactId)?.collectingBatch) {
      return;
    }

    const deferred = this.#deferredStartArtifacts.get(artifactId);
    const runner = this.#getArtifact(artifactId)?.runner;
    const current = this.captureRuntimeScope();

    const onDevCommandEvent = (event: CommandEvent, command: string) => {
      if (deferred?.size !== 1 || !runner || !current()) {
        return;
      }

      for (const id of deferred) {
        const action = runner.actions.get()[id];

        if (
          !action ||
          action.abortSignal.aborted ||
          !['pending', 'running'].includes(action.status) ||
          action.content.trim() !== command
        ) {
          return;
        }

        if (event.type === 'stdout' || event.type === 'stderr') {
          runner.observeDeferredStart(id);
        } else if (event.type === 'error' || (event.type === 'exit' && event.exitCode !== 0)) {
          runner.failAction(id, workbenchText('workbenchRuntime.preview.startFailed'));
        } else if (event.type === 'exit') {
          // A launcher can exit cleanly without establishing a serving process.
          runner.deferStart(id);
        }
      }
    };

    this.#deferredStartArtifacts.delete(artifactId);
    this.appendWorkspaceLog(workbenchText('workbenchRuntime.patch.deferredStartLog'));

    const refresh = this.#deferredRefreshArtifacts.get(artifactId);
    this.#deferredRefreshArtifacts.delete(artifactId);
    void (
      refresh
        ? this.#refreshPreviewAfterArtifactClose(artifactId, { ...refresh, onDevCommandEvent })
        : this.startPreviewServer({ onDevCommandEvent })
    ).catch(() => {
      this.appendWorkspaceLog(workbenchText('workbenchRuntime.preview.startFailed'));
    });
  }

  async #refreshPreviewAfterArtifactClose(
    artifactId: string,
    {
      enregistrer,
      interrupted,
      onDevCommandEvent,
    }: {
      enregistrer: boolean;
      interrupted?: boolean;
      onDevCommandEvent?: PreviewStartOptions['onDevCommandEvent'];
    },
  ) {
    const artifact = this.#getArtifact(artifactId);
    const signal = artifact?.batchController?.signal;
    const scope = this.captureRuntimeScope();
    const current = () => !signal?.aborted && scope();

    await this.loadRuntimeFiles('.').catch(() => {
      this.appendWorkspaceLog(workbenchText('workbenchRuntime.validation.previewRefreshSkipped'));
    });

    if (!current()) {
      return;
    }

    /*
     * A successful read-back followed by an older tree (or rejection of the
     * entire batch) cannot authorize publishing that tree as this generation.
     */
    if (signal && enregistrer && artifact) {
      const requestedFiles = Object.values(artifact.runner.actions.get()).some(
        (action) => action.type === 'file' || action.type === 'diff',
      );

      const writes = artifact.confirmedWrites;

      if (
        requestedFiles &&
        (!writes?.size ||
          Array.from(writes).some(
            ([name, write]) =>
              this.#filesStore.getFile(path.join(this.#runtime.workdir, name))?.content !== write.content,
          ))
      ) {
        this.#reportUnconfirmedStorage(artifactId);
        return;
      }
    }

    const previewManifestChanged = await this.#syncPreviewManifestFromRuntime().catch(() => {
      this.appendWorkspaceLog(
        workbenchText('workbenchRuntime.validation.dependencySyncSkipped', { artifact: artifactId }),
      );

      return false;
    });

    if (previewManifestChanged) {
      await this.loadRuntimeFiles('.').catch(() => undefined);
    }

    /*
     * Persist the generated app to durable project storage FIRST — before the
     * import-validation gate. validateGeneratedFiles throws MissingImportError for
     * any relative import that doesn't yet resolve (very common mid-generation: a
     * module emitted in a later boltAction, or a path typo), and the early-return
     * below previously skipped the save entirely, so the just-generated app was
     * LOST. Validation must only decide whether to (re)start the preview, never
     * whether the files are saved.
     */
    if (!current()) {
      return;
    }

    if (enregistrer && this.#projectId) {
      const saved = await this.#persistRuntimeFilesToProjectStorage(artifactId, interrupted);

      if (!current()) {
        return;
      }

      if (!saved) {
        this.#reportUnconfirmedStorage(artifactId);
        return;
      }
    }

    if (enregistrer && artifact?.batchController && artifact.messageId && artifact.confirmedWrites?.size) {
      this.#savedBatches.add(artifact.batchController);
      this.#checkpointProgress(decoderLane(artifact.messageId)?.messageId ?? artifact.messageId);
    }

    // Persist first, but never restart over unresolved or failed file changes.
    if (this.#hasOpenAgentPatchProposalsForArtifact(artifactId)) {
      this.#deferredRefreshArtifacts.set(artifactId, { enregistrer: false });
      this.appendWorkspaceLog(workbenchText('workbenchRuntime.patch.previewBlocked'));

      return;
    }

    if (!(await this.#validateWorkspaceImportsAfterArtifactClose(artifactId))) {
      return;
    }

    if (!current() || (signal && interrupted) || !this.#findPackageJsonEntry()) {
      return;
    }

    await this.restartPreviewServer(onDevCommandEvent ? { onDevCommandEvent } : undefined).catch(() => {
      this.appendWorkspaceLog(
        workbenchText('workbenchRuntime.validation.previewRestartSkipped', { artifact: artifactId }),
      );
    });
  }

  #reportUnconfirmedStorage(artifactId: string) {
    const owner = this.#getArtifact(artifactId)?.messageId;

    if (owner) {
      this.#checkpointWaiters.get(decoderLane(owner)?.messageId ?? owner)?.(true);
    }

    this.#deferredStartArtifacts.delete(artifactId);
    this.#deferredRefreshArtifacts.delete(artifactId);
    this.actionAlert.set({
      type: 'error',
      source: 'storage',
      title: workbenchText('workbenchRuntime.storage.unconfirmedTitle'),
      description: workbenchText('workbenchRuntime.storage.unconfirmedDetail'),
      content: '',
    });
  }

  async #validateWorkspaceImportsAfterArtifactClose(artifactId: string) {
    const files = this.#workspaceImportValidationFiles();

    const generatedFiles: GeneratedFile[] = [...files.entries()]

      /*
       * Exclude ALL .json files from this preview-path validation. This method
       * exists to catch unresolved IMPORTS in source files; JSON files (package.json,
       * tsconfig.json, *.config.json, …) have no JS imports, so dropping them loses
       * nothing for that check. Crucially, a malformed or empty config JSON (e.g. a
       * project seeded from storage where an earlier write was cut short, or a
       * tsconfig still mid-stream) must NOT hard-block the preview: validateGeneratedFiles
       * JSON-parses every .json and throws GeneratedFileJsonError, which returned
       * early and surfaced a dead "Preview Error: Invalid JSON in tsconfig.json:
       * Unexpected end of JSON input" with no path to recovery — even though vite
       * serves fine without a valid tsconfig and buildPreviewManifestRepair
       * synthesizes a valid package manifest moments later in startPreviewServer.
       * The agent-apply path (validateGeneratedFiles at patch time, above) still
       * validates every JSON the model emits, so the agent feedback loop is intact.
       */
      .filter(([filePath]) => !(filePath.split('/').pop() ?? '').toLowerCase().endsWith('.json'))
      .map(([filePath, content]) => ({
        path: filePath,
        content,
      }));

    try {
      await validateGeneratedFiles(generatedFiles, files);

      return true;
    } catch {
      const message = workbenchText('workbenchRuntime.validation.invalidImportDescription');

      this.actionAlert.set({
        type: 'error',
        title: workbenchText('workbenchRuntime.validation.invalidImportTitle'),
        description: message,
        content: message,
        source: 'preview',
      });
      this.appendWorkspaceLog(
        workbenchText('workbenchRuntime.validation.previewRestartBlocked', { artifact: artifactId }),
      );

      return false;
    }
  }

  async #syncPreviewManifestFromRuntime() {
    /*
     * A freshly provisioned workspace pod often returns 502/503 from the runtime
     * proxy for the first few seconds while it is still coming up. Without
     * retrying, the manifest sync (and therefore dependency installation) is
     * skipped entirely, leaving node_modules empty and the preview dead. Retry
     * the whole sync with exponential backoff on transient errors — the file
     * writes here are idempotent so re-running is safe.
     *
     * Budget: 8 attempts (~0.75+1.5+3+6+8+8+8 ≈ 35s) so the FIRST open of a
     * brand-new project — or the reopen of an older project whose workspace pod
     * was GC'd and must be re-provisioned cold — survives the gap between the pod
     * reporting Ready and the agent actually serving /files. The earlier 6-attempt
     * (~19s) budget could still expire on a slow cold/re-provision (sustained
     * 502s), silently skipping the sync → empty node_modules → dead preview; the
     * user is then directed to the "reinstall dependencies" recourse.
     */
    return withRuntimeRetry(() => this.#syncPreviewManifestFromRuntimeOnce(), {
      attempts: 8,
      onRetry: (attempt, delayMs) => {
        this.appendWorkspaceLog(
          workbenchText('workbenchRuntime.dependencies.retry', {
            attempt,
            seconds: Math.round(delayMs / 100) / 10,
          }),
        );
      },
    });
  }

  async #syncPreviewManifestFromRuntimeOnce() {
    const files = await collectRuntimeTextFiles(this.#runtime, '.', {
      excludeDirectory: (name) => PROJECT_STORAGE_SYNC_EXCLUDED_DIRECTORIES.has(name),
      excludeFile: (name) => PROJECT_STORAGE_SYNC_EXCLUDED_FILES.has(name),
    });

    /*
     * Project Doctor (holistic, pre-"Done"): reconcile default-import ↔
     * named-export mismatches across the WHOLE graph (not just the App entry the
     * per-file pass covers) and audit import resolution. This is where the
     * parallel role-lanes' inter-file inconsistencies get healed before the
     * manifest repair (package.json / vite / barrels) runs on the fixed files.
     */
    const doctor = runProjectDoctor(files);

    for (const [doctorPath, doctorContent] of Object.entries(doctor.fixups)) {
      await this.#runtime.writeFile(doctorPath, doctorContent);
      files[doctorPath] = doctorContent;
    }

    if (Object.keys(doctor.fixups).length) {
      this.appendWorkspaceLog(
        workbenchText('workbenchRuntime.doctor.fixedExports', {
          files: Object.keys(doctor.fixups).join(', '),
        }),
      );
    }

    for (const item of doctor.unresolved) {
      this.appendWorkspaceLog(
        workbenchText('workbenchRuntime.doctor.unresolvedImport', {
          specifier: item.specifier,
          importer: item.importer,
        }),
      );
    }

    const repair = buildPreviewManifestRepair(files);

    let changed = Object.keys(doctor.fixups).length > 0;

    if (repair.packageJson && (repair.packageJson.created || repair.packageJson.changed)) {
      await this.#runtime.writeFile(repair.packageJson.path, repair.packageJson.content);
      changed = true;

      if (repair.packageJson.created) {
        this.appendWorkspaceLog(
          workbenchText('workbenchRuntime.doctor.createdManifest', { file: repair.packageJson.path }),
        );
      }

      if (repair.packageJson.missingDependencies.length) {
        this.appendWorkspaceLog(
          workbenchText('workbenchRuntime.doctor.addedDependencies', {
            dependencies: repair.packageJson.missingDependencies.join(', '),
          }),
        );
      }

      if (repair.packageJson.addedScripts.length) {
        this.appendWorkspaceLog(
          workbenchText('workbenchRuntime.doctor.addedScripts', {
            scripts: repair.packageJson.addedScripts.join(', '),
          }),
        );
      }

      if (repair.packageJson.upgradedDependencies.length) {
        this.appendWorkspaceLog(
          workbenchText('workbenchRuntime.doctor.upgradedReact', {
            dependencies: repair.packageJson.upgradedDependencies.join(', '),
          }),
        );
      }
    }

    for (const file of repair.supplementalFiles) {
      await this.#runtime.writeFile(file.path, file.content);
      this.appendWorkspaceLog(workbenchText('workbenchRuntime.doctor.createdRuntimeFile', { file: file.path }));
      changed = true;
    }

    return changed;
  }

  async #persistRuntimeFilesToProjectStorage(artifactId: string, interrupted = false) {
    /*
     * Capture projectId + runtime as a consistent snapshot up-front. This is a
     * long async flow (collect files, zip) and WorkbenchStore is a singleton
     * whose #projectId/#runtime flip synchronously on a project switch. Re-reading
     * the LIVE this.#projectId at the archive POST below meant
     * a switch mid-flow sent one project's files to ANOTHER project's storage,
     * overwriting it. Bind both here and use the captured pair throughout.
     */
    const projectId = this.#projectId;
    const runtime = this.#runtime;

    if (!projectId) {
      return false;
    }

    try {
      const artifact = this.#getArtifact(artifactId);
      const writes = artifact?.confirmedWrites;
      const signal = artifact?.batchController?.signal;
      const current = this.captureRuntimeScope();

      if (interrupted && !writes?.size) {
        return false;
      }

      const sourceVersion = interrupted ? await this.#getArtifact(artifactId)?.sourceVersion : undefined;

      if (interrupted && sourceVersion === undefined) {
        this.appendWorkspaceLog(workbenchText('workbenchRuntime.storage.skipped', { artifact: artifactId }));
        return false;
      }

      const previousContents = interrupted
        ? Object.fromEntries(Array.from(writes!, ([path, write]) => [path, write.previous]))
        : undefined;
      const files = interrupted
        ? Object.fromEntries(Array.from(writes!, ([path, write]) => [path, write.content]))
        : await collectRuntimeTextFiles(runtime, '.', {
            excludeDirectory: (name) => PROJECT_STORAGE_SYNC_EXCLUDED_DIRECTORIES.has(name),
            excludeFile: (name) => PROJECT_STORAGE_SYNC_EXCLUDED_FILES.has(name),
          });

      /*
       * The archive is collected independently after manifest repairs. A
       * stale or partial listing must never replace durable project storage.
       */
      if (signal && !interrupted && writes) {
        for (const name of writes.keys()) {
          const relative = this.#relativeWorkbenchPath(name).replace(/^\.\//, '');

          if (isBinaryFilePath(relative) || PROJECT_STORAGE_SYNC_EXCLUDED_FILES.has(path.basename(relative))) {
            continue;
          }

          const live = this.#filesStore.getFile(path.join(runtime.workdir, relative));

          if (!live || files[relative] !== live.content) {
            return false;
          }
        }
      }

      const zip = new JSZip();

      const expected = new Map<string, number>();

      let totalBytes = 0;

      for (const [filePath, content] of Object.entries(files)) {
        const byteLength = new TextEncoder().encode(content).byteLength;

        if (byteLength > PROJECT_STORAGE_SYNC_MAX_FILE_BYTES) {
          this.appendWorkspaceLog(workbenchText('workbenchRuntime.storage.skippedLargeFile', { file: filePath }));
          return false;
        }

        if (totalBytes + byteLength > PROJECT_STORAGE_SYNC_MAX_TOTAL_BYTES) {
          this.appendWorkspaceLog(workbenchText('workbenchRuntime.storage.sizeLimit'));
          return false;
        }

        zip.file(filePath, content);
        expected.set(filePath, byteLength);
        totalBytes += byteLength;
      }

      if (!expected.size) {
        return false;
      }

      const zipBase64 = await zip.generateAsync({ type: 'base64' });

      if (signal?.aborted || !current()) {
        return false;
      }

      const response = await fetch(`/api/projects/${encodeURIComponent(projectId)}/files/import/zip`, {
        method: 'POST',
        credentials: 'include',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          zipBase64,

          /*
           * A replacement also clears the IDE transcript on the server.
           * Closing an artifact is an automatic merge, even when review
           * is off and there is no batch controller.
           */
          replaceExisting: false,
          previousContents,
          sourceVersion,
        }),
      });

      if (!response.ok) {
        throw Object.assign(new Error(), { code: 'PROJECT_IMPORT_HTTP_ERROR', status: response.status });
      }

      const receipt: unknown = await response.json();

      if (!receipt || typeof receipt !== 'object' || !('files' in receipt) || !Array.isArray(receipt.files)) {
        return false;
      }

      /*
       * The API returns path and UTF-8 size for persisted files. A redirect or
       * partial receipt cannot confirm the batch; never replay an unknown POST.
       */
      for (const entry of receipt.files) {
        if (expected.has(entry?.path) && expected.get(entry.path) === entry.sizeBytes) {
          expected.delete(entry.path);
        }
      }

      if (expected.size) {
        return false;
      }

      this.appendWorkspaceLog(
        workbenchText('workbenchRuntime.storage.synced', { count: Object.keys(files).length, artifact: artifactId }),
      );

      return true;
    } catch {
      this.appendWorkspaceLog(workbenchText('workbenchRuntime.storage.skipped', { artifact: artifactId }));
      return false;
    }
  }

  async #createAutomaticSnapshotBeforeLargeAiChange(data: ActionCallbackData) {
    if (this.#runtime.mode !== 'remote-kubernetes') {
      return;
    }

    if (this.#snapshottedArtifacts.has(data.artifactId)) {
      return;
    }

    const contentLength = data.action.type === 'file' ? data.action.content.length : 0;

    if (contentLength < 8_000) {
      return;
    }

    try {
      await this.#runtime.createSnapshot(
        workbenchText('workbenchRuntime.snapshot.beforeAi', { artifact: data.artifactId }),
      );

      /*
       * Mark as snapshotted only AFTER success. Setting the dedup marker first
       * meant a transient createSnapshot failure (exactly when a safety snapshot
       * matters) permanently suppressed the retry for this artifact.
       */
      this.#snapshottedArtifacts.add(data.artifactId);
    } catch (error) {
      console.warn('Failed to create automatic pre-AI snapshot:', error);
    }
  }

  actionStreamSampler = createSampler(async (data: ActionCallbackData, isStreaming: boolean = false) => {
    return await this._runAction(data, isStreaming);
  }, ACTION_STREAM_SAMPLE_INTERVAL_MS);

  #emitFileApplied(
    filePath: string,
    source: 'agent' | 'user' | 'system',
    metadata?: {
      artifactId?: string;
      actionId?: string;
    },
  ) {
    workspaceEvents.emit('file:applied', {
      filePath,
      source,
      ...metadata,
    });
  }

  #getArtifact(id: string) {
    const artifacts = this.artifacts.get();
    return artifacts[id];
  }

  async downloadZip() {
    const zip = new JSZip();
    const files = this.files.get();

    // Get the project name from the description input, or use a default name
    const projectName = (description.value ?? 'project').toLocaleLowerCase().split(' ').join('_');

    // Generate a simple 6-character hash based on the current timestamp
    const timestampHash = Date.now().toString(36).slice(-6);
    const uniqueProjectName = `${projectName}_${timestampHash}`;

    for (const [filePath, dirent] of Object.entries(files)) {
      if (dirent?.type === 'file') {
        const relativePath = extractRelativePath(filePath);

        /*
         * Binary files are stored base64-encoded — decode them into the zip so
         * images/fonts/assets are included instead of being silently dropped.
         */
        const fileOptions = dirent.isBinary ? { base64: true } : undefined;

        // split the path into segments
        const pathSegments = relativePath.split('/');

        // if there's more than one segment, we need to create folders
        if (pathSegments.length > 1) {
          let currentFolder = zip;

          for (let i = 0; i < pathSegments.length - 1; i++) {
            currentFolder = currentFolder.folder(pathSegments[i])!;
          }
          currentFolder.file(pathSegments[pathSegments.length - 1], dirent.content, fileOptions);
        } else {
          // if there's only one segment, it's a file in the root
          zip.file(relativePath, dirent.content, fileOptions);
        }
      }
    }

    // Generate the zip file and save it
    const content = await zip.generateAsync({ type: 'blob' });
    saveAs(content, `${uniqueProjectName}.zip`);
  }

  async syncFiles(targetHandle: FileSystemDirectoryHandle) {
    const files = this.files.get();
    const syncedFiles = [];

    for (const [filePath, dirent] of Object.entries(files)) {
      if (dirent?.type === 'file') {
        const relativePath = extractRelativePath(filePath);
        const pathSegments = relativePath.split('/');

        let currentHandle = targetHandle;

        for (let i = 0; i < pathSegments.length - 1; i++) {
          currentHandle = await currentHandle.getDirectoryHandle(pathSegments[i], { create: true });
        }

        // create or get the file
        const fileHandle = await currentHandle.getFileHandle(pathSegments[pathSegments.length - 1], {
          create: true,
        });

        /*
         * Write binary files too. They are stored base64-encoded, so decode them
         * into a Uint8Array before writing; otherwise (with the old `!isBinary`
         * filter) every image/font/favicon/PDF asset was silently dropped while
         * the caller still reported "Files synced successfully".
         */
        const writable = await fileHandle.createWritable();
        await writable.write(syncWriteContent(dirent));
        await writable.close();

        syncedFiles.push(relativePath);
      }
    }

    return syncedFiles;
  }

  async pushToRepository(
    provider: 'github' | 'gitlab',
    repoName: string,
    commitMessage?: string,
    username?: string,
    token?: string,
    isPrivate: boolean = false,
    branchName: string = 'main',
  ) {
    try {
      const isGitHub = provider === 'github';
      const isGitLab = provider === 'gitlab';

      const authToken = token || Cookies.get(isGitHub ? 'githubToken' : 'gitlabToken');
      const owner = username || Cookies.get(isGitHub ? 'githubUsername' : 'gitlabUsername');

      if (!authToken || !owner) {
        throw new Error(workbenchText('workbenchRuntime.repository.credentialsMissing', { provider }));
      }

      const files = this.files.get();

      if (!files || Object.keys(files).length === 0) {
        throw new Error(workbenchText('workbenchRuntime.repository.noFiles'));
      }

      if (isGitHub) {
        // Initialize Octokit with the auth token
        const octokit = new Octokit({ auth: authToken });

        // Check if the repository already exists before creating it
        let repo: RestEndpointMethodTypes['repos']['get']['response']['data'];
        let visibilityJustChanged = false;

        try {
          const resp = await octokit.repos.get({ owner, repo: repoName });
          repo = resp.data;
          console.log('Repository already exists, using existing repo');

          // Check if we need to update visibility of existing repo
          if (repo.private !== isPrivate) {
            console.log(
              `Updating repository visibility from ${repo.private ? 'private' : 'public'} to ${isPrivate ? 'private' : 'public'}`,
            );

            try {
              // Update repository visibility using the update method
              const { data: updatedRepo } = await octokit.repos.update({
                owner,
                repo: repoName,
                private: isPrivate,
              });

              console.log('Repository visibility updated successfully');
              repo = updatedRepo;
              visibilityJustChanged = true;

              // Add a delay after changing visibility to allow GitHub to fully process the change
              console.log('Waiting for visibility change to propagate...');
              await new Promise((resolve) => setTimeout(resolve, 3000)); // 3 second delay
            } catch (visibilityError) {
              console.error('Failed to update repository visibility:', visibilityError);

              // Continue with push even if visibility update fails
            }
          }
        } catch (error) {
          if (error instanceof Error && 'status' in error && error.status === 404) {
            // Repository doesn't exist, so create a new one
            console.log(`Creating new repository with private=${isPrivate}`);

            // Create new repository with specified privacy setting
            const createRepoOptions = {
              name: repoName,
              private: isPrivate,
              auto_init: true,
            };

            console.log('Create repo options:', createRepoOptions);

            const { data: newRepo } = await octokit.repos.createForAuthenticatedUser(createRepoOptions);

            console.log('Repository created:', newRepo.html_url, 'Private:', newRepo.private);
            repo = newRepo;

            // Add a small delay after creating a repository to allow GitHub to fully initialize it
            console.log('Waiting for repository to initialize...');
            await new Promise((resolve) => setTimeout(resolve, 2000)); // 2 second delay
          } else {
            console.error('Cannot create repo:', error);
            throw error; // Some other error occurred
          }
        }

        // Get all files
        const files = this.files.get();

        if (!files || Object.keys(files).length === 0) {
          throw new Error(workbenchText('workbenchRuntime.repository.noFiles'));
        }

        // Function to push files with retry logic
        const pushFilesToRepo = async (attempt = 1): Promise<string> => {
          const maxAttempts = 3;

          try {
            console.log(`Pushing files to repository (attempt ${attempt}/${maxAttempts})...`);

            // Create blobs for each file
            const blobs = await Promise.all(
              Object.entries(files).map(async ([filePath, dirent]) => {
                if (dirent?.type === 'file') {
                  /*
                   * Guard on file type, not content truthiness: an empty file
                   * (content === '') is a legitimate file (.gitkeep, empty
                   * __init__.py, placeholder modules) and must be committed.
                   * Treat missing content as an empty blob.
                   */
                  const content = dirent.content ?? '';

                  const { data: blob } = await octokit.git.createBlob({
                    owner: repo.owner.login,
                    repo: repo.name,

                    /*
                     * Binary files are stored as a base64 string already
                     * (FilesStore sets isBinary + base64 content), so re-encoding
                     * them produced base64-of-base64 and corrupted the asset on
                     * push. Send binary content as-is; encode text as base64
                     * (Buffer.from('').toString('base64') === '' is a valid
                     * empty blob).
                     */
                    content: dirent.isBinary ? content : Buffer.from(content).toString('base64'),
                    encoding: 'base64',
                  });

                  return { path: extractRelativePath(filePath), sha: blob.sha };
                }

                return null;
              }),
            );

            const validBlobs = blobs.filter(Boolean); // Filter out any undefined blobs

            if (validBlobs.length === 0) {
              throw new Error(workbenchText('workbenchRuntime.repository.noValidFiles'));
            }

            // Refresh repository reference to ensure we have the latest data
            const repoRefresh = await octokit.repos.get({ owner, repo: repoName });
            repo = repoRefresh.data;

            /*
             * Push to the requested branch (falling back to the repo default),
             * not unconditionally to the default branch.
             */
            const targetBranch = branchName || repo.default_branch || 'main';

            /*
             * Resolve the base commit: prefer the target branch's tip, but if
             * that branch doesn't exist yet, branch off the repo's default branch.
             */
            let latestCommitSha: string;
            let targetRefExists = true;

            try {
              const { data: ref } = await octokit.git.getRef({
                owner: repo.owner.login,
                repo: repo.name,
                ref: `heads/${targetBranch}`,
              });
              latestCommitSha = ref.object.sha;
            } catch {
              targetRefExists = false;

              const { data: defaultRef } = await octokit.git.getRef({
                owner: repo.owner.login,
                repo: repo.name,
                ref: `heads/${repo.default_branch || 'main'}`,
              });
              latestCommitSha = defaultRef.object.sha;
            }

            // Create a new tree
            const { data: newTree } = await octokit.git.createTree({
              owner: repo.owner.login,
              repo: repo.name,
              base_tree: latestCommitSha,
              tree: validBlobs.map((blob) => ({
                path: blob!.path,
                mode: '100644',
                type: 'blob',
                sha: blob!.sha,
              })),
            });

            // Create a new commit
            const { data: newCommit } = await octokit.git.createCommit({
              owner: repo.owner.login,
              repo: repo.name,
              message: commitMessage || workbenchText('workbenchRuntime.repository.initialCommit'),
              tree: newTree.sha,
              parents: [latestCommitSha],
            });

            // Update the target branch ref, or create it when pushing to a new branch.
            if (targetRefExists) {
              await octokit.git.updateRef({
                owner: repo.owner.login,
                repo: repo.name,
                ref: `heads/${targetBranch}`,
                sha: newCommit.sha,
              });
            } else {
              await octokit.git.createRef({
                owner: repo.owner.login,
                repo: repo.name,
                ref: `refs/heads/${targetBranch}`,
                sha: newCommit.sha,
              });
            }

            console.log('Files successfully pushed to repository');

            return repo.html_url;
          } catch (error) {
            console.error(`Error during push attempt ${attempt}:`, error);

            // If we've just changed visibility and this is not our last attempt, wait and retry
            if ((visibilityJustChanged || attempt === 1) && attempt < maxAttempts) {
              const delayMs = attempt * 2000; // Increasing delay with each attempt
              console.log(`Waiting ${delayMs}ms before retry...`);
              await new Promise((resolve) => setTimeout(resolve, delayMs));

              return pushFilesToRepo(attempt + 1);
            }

            throw error; // Rethrow if we're out of attempts
          }
        };

        // Execute the push function with retry logic
        const repoUrl = await pushFilesToRepo();

        // Return the repository URL
        return repoUrl;
      }

      if (isGitLab) {
        const gitLabApiService = new GitLabApiService(authToken, 'https://gitlab.com');

        // Check or create repo
        let repo = await gitLabApiService.getProject(owner, repoName);

        if (!repo) {
          repo = await gitLabApiService.createProject(repoName, isPrivate);
          await new Promise((r) => setTimeout(r, 2000)); // Wait for repo initialization
        }

        // Check if branch exists, create if not
        const branchAlreadyExists = await gitLabApiService.branchExists(repo.id, branchName).catch(() => false);

        if (!branchAlreadyExists && repo.default_branch) {
          /*
           * Only fork from an existing default branch. A freshly-created GitLab
           * project (initialize_with_readme: false) is empty and has no
           * default_branch — calling createBranch with an undefined ref throws
           * and aborts the whole push. commitFiles below creates the branch
           * implicitly on the first commit, so skip createBranch in that case.
           */
          await gitLabApiService.createBranch(repo.id, branchName, repo.default_branch);
          await new Promise((r) => setTimeout(r, 1000));
        }

        const actions = Object.entries(files).reduce(
          (acc, [filePath, dirent]) => {
            if (dirent?.type === 'file') {
              /*
               * Guard on file type, not content truthiness: an empty file
               * (content === '') is a legitimate file (.gitkeep, empty
               * __init__.py, placeholder modules) and must be committed.
               * Treat missing content as an empty string.
               */
              acc.push({
                action: 'create',
                file_path: extractRelativePath(filePath),
                content: dirent.content ?? '',

                /*
                 * Binary content is stored as base64; tell GitLab so it decodes
                 * it instead of committing the literal base64 text (corruption).
                 */
                ...(dirent.isBinary ? { encoding: 'base64' as const } : {}),
              });
            }

            return acc;
          },
          [] as { action: 'create' | 'update'; file_path: string; content: string; encoding?: 'base64' | 'text' }[],
        );

        // Check which files exist and update action accordingly
        for (const action of actions) {
          const fileCheck = await gitLabApiService.getFile(repo.id, action.file_path, branchName);

          if (fileCheck.ok) {
            action.action = 'update';
          }
        }

        // Commit all files
        await gitLabApiService.commitFiles(repo.id, {
          branch: branchName,
          commit_message: commitMessage || workbenchText('workbenchRuntime.repository.multipleFilesCommit'),
          actions,
        });

        return repo.web_url;
      }

      // Should not reach here since we only handle GitHub and GitLab
      throw new Error(workbenchText('workbenchRuntime.repository.unsupportedProvider', { provider }));
    } catch (error) {
      console.error('Error pushing to repository:', error);
      throw error; // Rethrow the error for further handling
    }
  }
}

export const workbenchStore = new WorkbenchStore();
