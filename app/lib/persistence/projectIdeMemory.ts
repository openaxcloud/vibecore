import type { Message } from 'ai';
import type { IChatMetadata } from './db';
import { pruneToBudget, writeWithinBudget } from './ide-memory-budget';
import { historyViewer } from './project-chat-scope';
import type { FirstIdeaProvenance } from '~/lib/chat/first-idea-provenance';
import { formatPersistenceRuntimeCopy, getPersistenceRuntimeCopy } from '~/lib/i18n/catalogs/persistence-runtime';
import { createSingleFlight } from '~/lib/ide/single-flight';

export type ProjectIdePanel = 'webview' | 'console' | 'network' | 'files';
export type ProjectIdeWorkspacePanel =
  | 'editor'
  | 'preview'
  | 'files'
  | 'search'
  | 'locks'
  | 'overview'
  | 'database'
  | 'object-storage'
  | 'packages'
  | 'monitoring'
  | 'extensions'
  | 'integrations'
  | 'workflows'
  | 'debugger'
  | 'deployments'
  | 'security'
  | 'env'
  | 'secrets'
  | 'git'
  | 'activity'
  | 'terminal'
  | 'logs'
  | 'collaborators'
  | 'domains'
  | 'snapshots'
  | 'settings';
export type ProjectMobilePanel = 'chat' | 'files' | 'editor' | 'search' | 'locks' | 'terminal' | 'preview' | 'deploy';

export interface ProjectIdePaneTab {
  id: string;
  panel: ProjectIdeWorkspacePanel;
  pinned?: boolean;
  filePath?: string;
  preview?: boolean;
}

export type ProjectIdePaneLeaf = {
  type: 'leaf';
  id: string;
  tabs: ProjectIdePaneTab[];
  activeTabId?: string;
};

export type ProjectIdePaneSplit = {
  type: 'split';
  id: string;

  /**
   * RPL-IDE-001.2: panes split horizontally AND vertically. Older persisted
   * layouts only stored `'horizontal'`; the field stays a superset so existing
   * JSON keeps loading (additive migration).
   */
  direction: 'horizontal' | 'vertical';

  /** Fraction occupied by `first`, clamped 0.1–0.9. Absent on legacy 50/50 splits. */
  ratio?: number;
  first: ProjectIdePaneNode;
  second: ProjectIdePaneNode;
};

export type ProjectIdePaneNode = ProjectIdePaneLeaf | ProjectIdePaneSplit;

/**
 * RPL-IDE-001.3: a pane that has been popped out of the docked tree into a
 * floating position within the window. `dockOrigin` lets it return to exactly
 * where it came from.
 */
export interface ProjectIdeFloatingPane {
  id: string;
  pane: ProjectIdePaneLeaf;
  bounds: { x: number; y: number; width: number; height: number };
  zIndex: number;
  dockOrigin?: unknown;
}

export interface ProjectIdeMemory {
  chat?: {
    id?: string;
    urlId?: string;
    description?: string;
    metadata?: IChatMetadata;
    messages?: Message[];
    archivedMessages?: Message[];
    clearMessages?: boolean;

    /** This queued prompt is waiting for an explicit retry. Older records only mark credential failures. */
    manualRetryPromptId?: string;
    manualRetryReason?: 'authentication' | 'unavailable';
    firstProjectIdea?: FirstIdeaProvenance;
    pendingPrompt?: {
      id: string;
      prompt: string;
      model?: string;
      provider?: string;
      createdAt: string;
      aiFallback?: boolean;
      aiFallbackReason?: string;
    } | null;

    /*
     * LE PROMPT N'EST JAMAIS DÉTRUIT.
     *
     * `pendingPrompt` était mis à `null` par deux chemins distincts, sans trace.
     * Mesuré en production le 2026-09-06 : sur 22 projets échoués — créés depuis
     * un prompt, aucune application produite — impossible de distinguer « jamais
     * écrit » de « effacé ». Sept portaient `null`, trois n'avaient pas la clé, et
     * rien ne disait lequel des deux effaceurs était passé. Ce trou de diagnostic
     * a coûté une enquête entière sur un projet réel.
     *
     * Le prompt est désormais DÉPLACÉ ici plutôt que supprimé :
     *   - `reason` dit QUI a effacé, `clearedAt` QUAND ;
     *   - et la récupération reste possible, ce dont a précisément besoin le
     *     bouton « Générer l'application ».
     *
     * Aucun risque de fuite : ce champ vit dans `ProjectIdeState`, côté serveur,
     * jamais dans un fichier de projet. C'est la raison même pour laquelle
     * BUG-QA-PROMPT-IN-README a sorti le prompt du README, qui lui est exporté
     * en ZIP et commité chez l'utilisateur.
     */
    consumedPrompt?: {
      id: string;
      prompt: string;
      model?: string;
      provider?: string;
      createdAt: string;
      aiFallback?: boolean;
      aiFallbackReason?: string;

      /** Horodatage de l'effacement. */
      clearedAt: string;

      /** Qui a effacé : génération aboutie, ou rejeu jugé inutile. */
      reason: 'generated' | 'skipped-existing-app' | 'cancelled';
    } | null;
    conversations?: Array<{
      id: string;
      title?: string;
      messages: Message[];
      createdAt?: string;
      updatedAt?: string;

      /*
       * Sprint 6 — branching. Optional so existing flat conversations
       * stay valid. `parentId` points to another entry in the same
       * `conversations[]` list; `branchedFromMessageId` is the message
       * inside the parent's `messages[]` where the fork happened.
       */
      parentId?: string;
      branchedFromMessageId?: string;
      archivedFromMessageId?: string;
    }>;
  };
  ui?: {
    selectedFile?: string;
    currentView?: string;
    rightPanel?: ProjectIdePanel;
    rightPanelOpen?: boolean;
    rightPanelMode?: 'files' | 'preview-logs';
    rightPanelWidth?: number;
    workspaceTabs?: ProjectIdeWorkspacePanel[];
    activeWorkspacePanel?: ProjectIdeWorkspacePanel;
    paneTree?: ProjectIdePaneNode;
    activePaneId?: string;

    /** RPL-IDE-001.3: floating panes of the primary (window-main) window. */
    floatingPanes?: ProjectIdeFloatingPane[];

    /**
     * RPL-IDE-001.1: per-window Project Editor layouts. Each browser tab/window
     * (keyed by its `peWindow` id) persists its own docked tree + floating panes
     * so multiple screens stay coherent and independent across reloads. The
     * legacy `paneTree`/`activePaneId`/`floatingPanes` above remain the source of
     * truth for `window-main` (back-compat); secondary windows live only here.
     */
    projectEditorWindows?: Record<
      string,
      {
        paneTree?: ProjectIdePaneNode;
        activePaneId?: string;
        floatingPanes?: ProjectIdeFloatingPane[];
        updatedAt?: string;
      }
    >;
    agentWidth?: number;
    terminalBottomOpen?: boolean;
    terminalBottomHeight?: number;
    cursorPositions?: Record<string, { line: number; column: number; offset?: number }>;
    scrollPositions?: Record<string, number>;
    recentTabIds?: string[];
    closedTabs?: ProjectIdePaneTab[];
    mobilePanel?: ProjectMobilePanel;
    showWorkbench?: boolean;
    previewIndex?: number;
    previewPath?: string;
    editorMinimapEnabled?: boolean;
    lockedItems?: Array<{ path: string; type: 'file' | 'folder' }>;
    deletedPaths?: string[];

    /*
     * Sprint 3/4 polish — most-recently-used lists that the composer
     * palettes boost in their fuzzy ranking. Capped to RECENT_LIMIT to
     * keep the JSON payload reasonable; deduped MRU-first.
     */
    recentMentionedFilePaths?: string[];
    recentSlashCommandIds?: string[];
  };
  updatedAt?: string;
}

type IdeStateEnvelope = {
  ideState?: {
    projectId?: string;
    state?: ProjectIdeMemory;
    version?: number;
    updatedAt?: string;
  } | null;
};

const memoryCache = new Map<string, ProjectIdeMemory>();

/**
 * Entrées du cache qui font AUTORITÉ, c'est-à-dire venues d'une lecture serveur.
 *
 * Le défaut : `saveProjectIdeMemory` peuple `memoryCache`. Une sauvegarde
 * précoce — la sélection de modèle, par exemple — y installe donc l'état
 * PARTIEL du client, et toute lecture ultérieure est servie par cette entrée
 * sans jamais interroger le serveur.
 *
 * Tracé le 2026-09-02, dans cet ordre :
 *   SAUVEGARDE peuple le cache — aiConversationId=ABSENT
 *   lecture servie par le CACHE — aiConversationId=ABSENT   (×5)
 *   useChatHistory RESOLU en 2 ms
 *
 * Conséquence : `chatMetadata` était posé sans identifiant de conversation, donc
 * l'hydratation n'avait rien à charger, donc transcription vide pour toute la
 * durée de la page. Le réseau n'y était pour rien — ce qui explique enfin
 * pourquoi allonger l'échéance de lecture ne changeait rien.
 *
 * C'est la famille de BUG-CREATE-011 : un état partiel local qui écrase un état
 * plus riche. Ici dans le cache, pas sur le serveur — côté serveur la fusion est
 * correcte, vérifié séparément.
 */
const entreesFaisantAutorite = new Set<string>();
const pendingSaves = new Map<string, Promise<void>>();
const pendingDirty = new Map<string, ProjectIdeMemory>();
const crossTabListeners = new Map<string, Set<(memory: ProjectIdeMemory) => void>>();

/*
 * Phase 0 #4 — last-known server `version` per scope. The server returns
 * it via the `etag` response header on GET/PUT (and as `ideState.version`
 * in the body). We send it back as `If-Match` on the next PUT so a second
 * tab with a stale version is rejected with 412 instead of silently
 * clobbering the other tab's writes.
 */
const versionByProject = new Map<string, number>();
const acknowledgedMessages = new Map<string, Message[]>();

/** Chargements `ide-state` en vol, par clé de portée (projet ou workspace). */
const ideMemoryInFlight = createSingleFlight<ProjectIdeMemory>();

/*
 * Workspace isolation — when a `workspaceId` is supplied the IDE state is
 * scoped to that workspace and routed through `/api/workspaces/:id/ide-state`
 * (which has the same If-Match/ETag contract as the project-level endpoint).
 * Without a workspaceId we fall back to the legacy project-scoped endpoint so
 * users on projects that haven't been migrated to workspaces still see their
 * persisted state.
 *
 * The scope key is used as the map key for every cache the file maintains
 * (memoryCache, pendingDirty, versionByProject, listeners, debounced saves)
 * and as the localStorage suffix. Only callers without a bound identity use
 * the legacy keys. A signed-in editor never adopts an unowned local copy.
 */
const owners = new Map<string, { viewer: string; projectId: string; workspaceId?: string }>();

function scopeKey(projectId: string, workspaceId?: string): string {
  const viewer = historyViewer();

  if (!viewer) {
    return workspaceId ? `workspace:${workspaceId}` : projectId;
  }

  const key = JSON.stringify(['history', viewer, projectId, workspaceId ?? null]);
  owners.set(key, { viewer, projectId, workspaceId });

  return key;
}

function scopeEndpoint(projectId: string, workspaceId?: string): string {
  return workspaceId
    ? `/api/workspaces/${encodeURIComponent(workspaceId)}/ide-state`
    : `/api/projects/${encodeURIComponent(projectId)}/ide-state`;
}

/*
 * `persistWithRetry` and `runDebouncedSave` are invoked off the call stack
 * (debounce timers, lifecycle flush, retry loop) so they can't recompute the
 * endpoint URL from the caller's arguments. We record it here when a save is
 * enqueued and read it back later — workspace-scoped saves keep hitting the
 * workspace endpoint even when triggered by a `pagehide` event.
 */
const scopeEndpoints = new Map<string, string>();

/**
 * Coalesce rapid-fire saves (one per chat-stream tick, drag-resize, scroll, …)
 * into a single network PUT. The cache + localStorage writes stay synchronous
 * so reads always see the latest state, but the `/api/projects/:id/ide-state`
 * PUT — and the `project.ide_state.save` audit event it emits — only fires
 * once per debounce window.
 */
interface DebouncedSaveEntry {
  timer: ReturnType<typeof setTimeout>;
  promise: Promise<void>;
  resolve: () => void;
  reject: (error: unknown) => void;
}

const pendingDebouncedSaves = new Map<string, DebouncedSaveEntry>();

/*
 * Phase 0 #4 — Debounce IDE-state network saves to 1.5 s so chat-stream
 * ticks, drag-resize, scroll and cursor moves don't each fire their own
 * PUT. flushProjectIdeMemorySaves() is wired below to fire on
 * visibilitychange === 'hidden' and beforeunload so we don't lose state
 * on a tab close or navigation that happens inside the debounce window.
 */
const DEFAULT_SAVE_DEBOUNCE_MS = 1_500;

let saveDebounceMs = DEFAULT_SAVE_DEBOUNCE_MS;

let storageListenerInstalled = false;
export const PROJECT_IDE_MEMORY_STORAGE_PREFIX = 'vibecore.projectIdeMemory';
export const PROJECT_IDE_MEMORY_LOAD_TIMEOUT_MS = 5_000;

/**
 * Échéances successives d'une lecture, quand aucun repli local n'existe.
 *
 * Le défaut : l'échéance était unique et fixe, et son échec était TERMINAL pour
 * la page. Mesuré — `getProjectIdeMemory` rejetait à 5004 ms sur
 * `AbortError: Fetch is aborted` ; `chatMetadata` n'était alors jamais posé,
 * donc aucun identifiant de conversation, donc transcription vide pour toute la
 * durée de la page. Corrélation mesurée : la transcription s'affiche EXACTEMENT
 * quand cette lecture aboutit — 6 lignes à 335 ms, 0 ligne quand elle avorte.
 *
 * La première échéance reste courte : quand un repli local existe, on préfère
 * toujours l'afficher tout de suite plutôt que d'attendre le réseau. Les
 * suivantes sont patientes, parce qu'un téléphone en réseau mobile mérite plus
 * que cinq secondes avant qu'on renonce définitivement.
 */
export const PROJECT_IDE_MEMORY_LOAD_DEADLINES_MS = [PROJECT_IDE_MEMORY_LOAD_TIMEOUT_MS, 12_000, 25_000];

/** Recul entre deux tentatives ; une de moins que d'échéances. */
export const PROJECT_IDE_MEMORY_LOAD_RETRY_DELAYS_MS = [400, 1_200];

const SAVE_RETRY_DELAYS_MS = [1_000, 4_000, 12_000];
const PROJECT_IDE_MEMORY_AUTH_STATUSES = new Set([401, 403]);

/*
 * Conservative cap for `fetch(..., { keepalive: true })` request bodies. The
 * Fetch spec / browsers limit the combined size of all in-flight keepalive
 * requests to ~64 KiB; over that the fetch rejects with a TypeError. We keep a
 * margin and only enable keepalive when the IDE-state body fits, so an
 * oversized state doesn't make the whole unload flush throw.
 */
const KEEPALIVE_MAX_BODY_BYTES = 60_000;

/*
 * Set once any unload-class lifecycle event fires (pagehide / beforeunload /
 * visibilitychange→hidden). While true, the flush PUT is sent with
 * `keepalive: true` so the browser does not abort the request when the document
 * is torn down — without it the just-flushed save is canceled in flight and the
 * most recent debounced IDE-state delta is lost, defeating the flush listeners.
 */
let documentUnloading = false;

function messageKey(message: Message, index: number) {
  return message.id ?? `${message.role}:${index}:${String(message.content).slice(0, 80)}`;
}

function mergeMessages(existing: Message[] | undefined, incoming: Message[] | undefined, clearMessages?: boolean) {
  if (incoming === undefined) {
    return existing;
  }

  if (clearMessages) {
    return incoming;
  }

  if (!existing?.length || !incoming.length) {
    return existing?.length && !incoming.length ? existing : incoming;
  }

  const order: string[] = [];
  const byKey = new Map<string, Message>();

  existing.forEach((message, index) => {
    const key = messageKey(message, index);
    order.push(key);
    byKey.set(key, message);
  });

  incoming.forEach((message, index) => {
    const key = messageKey(message, index);

    if (!byKey.has(key)) {
      order.push(key);
    }

    byKey.set(key, message);
  });

  return order.map((key) => byKey.get(key)).filter((message): message is Message => Boolean(message));
}

function mergeProjectIdeMemory(existing: ProjectIdeMemory, patch: ProjectIdeMemory): ProjectIdeMemory {
  const clearMessages = patch.chat?.clearMessages;

  const mergedChat = patch.chat
    ? {
        ...existing.chat,
        ...patch.chat,
        messages: mergeMessages(existing.chat?.messages, patch.chat.messages, clearMessages),

        /*
         * Honor clearMessages for archived messages too. Without it archived is
         * union-merged forever and can never shrink, so messages removed by a
         * rewind resurface on the next reload.
         */
        archivedMessages: mergeMessages(existing.chat?.archivedMessages, patch.chat.archivedMessages, clearMessages),
        conversations: patch.chat.conversations ?? existing.chat?.conversations,
      }
    : existing.chat;

  if (mergedChat) {
    delete mergedChat.clearMessages;
  }

  return {
    ...existing,
    ...patch,
    chat: mergedChat,
    ui: { ...existing.ui, ...patch.ui },
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Build the to-PUT payload, re-attaching the chat REPLACE flag.
 *
 * `mergeProjectIdeMemory` strips `chat.clearMessages` from the cached `memory`
 * (the server only honours it on the wire), so we re-add it here when the
 * current patch carries it. Crucially we also OR-in any `clearMessages` already
 * sitting in a *pending* dirty payload for the same scope: rapid-fire saves are
 * coalesced into a single PUT inside the 1.5 s debounce window, and a later
 * ordinary chat-scope save (e.g. `{ chat: { pendingPrompt: null } }`) must not
 * silently drop the REPLACE semantics of an earlier authoritative chat replace
 * (rewind / message-delete). Without this stickiness the coalesced PUT omits
 * `clearMessages`, the server union-merges instead of replacing, and the
 * messages a rewind removed resurrect on the next reload.
 */
function memoryForServerSave(
  memory: ProjectIdeMemory,
  patch: ProjectIdeMemory,
  pending?: ProjectIdeMemory,
): ProjectIdeMemory {
  const dirty: ProjectIdeMemory = { updatedAt: memory.updatedAt };

  // Le serveur fusionne les domaines : déplacer un onglet ne renvoie pas le fil.
  if (patch.ui || pending?.ui) {
    // Never promote unrelated cached fields to local edits on a 412 retry.
    dirty.ui = { ...pending?.ui, ...patch.ui };
  }

  if (patch.chat || pending?.chat) {
    // Coalesce local messages by id without replaying replies from the read cache.
    dirty.chat = patch.chat ? mergeProjectIdeMemory(pending ?? {}, patch).chat : pending?.chat;
  }

  const clearMessages = patch.chat?.clearMessages || pending?.chat?.clearMessages;

  if (!clearMessages) {
    return dirty;
  }

  return {
    ...dirty,
    chat: {
      ...dirty.chat,
      clearMessages: true,
    },
  };
}

export function getProjectIdeMemoryStorageKey(projectId: string, workspaceId?: string) {
  return `${PROJECT_IDE_MEMORY_STORAGE_PREFIX}:${scopeKey(projectId, workspaceId)}`;
}

/**
 * Synchronous read of the authoritative in-memory cache (the same map every
 * save/merge updates). Callers that mutate-then-save should read from here at
 * mutation time rather than closing over a lagging React state snapshot — the
 * latter causes lost updates when two mutations are dispatched before a re-render.
 */
export function getProjectIdeMemorySync(projectId: string, workspaceId?: string): ProjectIdeMemory | undefined {
  return memoryCache.get(scopeKey(projectId, workspaceId));
}

function storageKeyForScope(scope: string) {
  return `${PROJECT_IDE_MEMORY_STORAGE_PREFIX}:${scope}`;
}

function localStorageAvailable() {
  return typeof globalThis !== 'undefined' && typeof globalThis.localStorage !== 'undefined';
}

function readLocalProjectIdeMemory(scope: string): ProjectIdeMemory | undefined {
  if (!localStorageAvailable()) {
    return undefined;
  }

  try {
    const raw = globalThis.localStorage.getItem(storageKeyForScope(scope));

    if (!raw) {
      return undefined;
    }

    const parsed = JSON.parse(raw) as ProjectIdeMemory;

    return parsed && typeof parsed === 'object' ? parsed : undefined;
  } catch (error) {
    console.error('Failed to read local project IDE memory', error);

    return undefined;
  }
}

function writeLocalProjectIdeMemory(scope: string, memory: ProjectIdeMemory) {
  if (!localStorageAvailable()) {
    return;
  }

  /*
   * Écriture SOUS BUDGET, et qui ne lève jamais.
   *
   * Un simple `try/catch` ne suffisait pas : il évitait la levée mais laissait le
   * stockage saturé, donc TOUTES les écritures suivantes échouaient en silence et
   * la mémoire IDE devenait inutile. `writeWithinBudget` fait de la place en
   * évinçant les autres projets, puis retente une fois.
   */
  try {
    const key = storageKeyForScope(scope);

    const outcome = writeWithinBudget(
      globalThis.localStorage,
      PROJECT_IDE_MEMORY_STORAGE_PREFIX,
      key,
      JSON.stringify(memory),
    );

    if (outcome !== 'written') {
      console.warn('Project IDE memory write degraded', { scope, outcome });
    }
  } catch (error) {
    /*
     * Filet de dernier recours. `writeWithinBudget` est écrit pour ne pas lever,
     * mais cette écriture est appelée depuis la boucle de génération : une
     * exception ici la casserait, et c'est précisément le défaut d'origine.
     */
    console.error('Failed to write local project IDE memory', error);
  }
}

/*
 * Purge déclenchée au CHARGEMENT DU MODULE, côté navigateur uniquement.
 *
 * Placée ici et pas dans un composant : ce module est importé par tout ce qui lit
 * la mémoire IDE, donc aucun appelant ne peut l'oublier. `localStorageAvailable()`
 * la rend inerte au rendu serveur, et le drapeau la rend idempotente — un second
 * import ne repurge pas.
 */
if (
  typeof globalThis !== 'undefined' &&
  typeof (globalThis as { localStorage?: unknown }).localStorage !== 'undefined'
) {
  queueMicrotask(() => {
    pruneProjectIdeMemoryOnBoot();
  });
}

/**
 * Purge au démarrage : sans elle, un navigateur DÉJÀ saturé reste cassé jusqu'à
 * une purge manuelle. C'est exactement ce qu'il a fallu faire à la main en
 * production, sur un stockage arrivé à 10 Mo pour 64 projets.
 *
 * Idempotente et silencieuse : sous le budget, elle ne fait rien.
 */
let purgeFaite = false;

export function pruneProjectIdeMemoryOnBoot(): string[] {
  if (purgeFaite) {
    return [];
  }

  purgeFaite = true;

  return prunerMaintenant();
}

function prunerMaintenant(): string[] {
  if (!localStorageAvailable()) {
    return [];
  }

  try {
    const evicted = pruneToBudget(globalThis.localStorage, PROJECT_IDE_MEMORY_STORAGE_PREFIX);

    if (evicted.length > 0) {
      console.warn(`Project IDE memory: evicted ${evicted.length} stale project entr(y|ies) to stay within budget`);
    }

    return evicted;
  } catch (error) {
    console.error('Project IDE memory prune skipped', error);

    return [];
  }
}

/**
 * Réunit les métadonnées de conversation des deux côtés.
 *
 * `newerMemory` ne fusionne pas : elle CHOISIT un objet entier selon
 * `updatedAt`. Une sauvegarde locale, plus récente mais plus pauvre, remplaçait
 * donc en bloc l'état serveur — et emportait `aiConversationId` avec elle.
 * Mesuré : le client sauvegarde `{selectedModel, selectedProvider}`, la lecture
 * suivante rend cet objet-là, `chatMetadata` est posé sans identifiant de
 * conversation, et la transcription reste vide pour toute la durée de la page.
 *
 * On garde le choix de `newerMemory` — le plus récent fait foi — mais on
 * complète ses métadonnées avec les clés que l'autre côté est seul à porter.
 * Le gagnant garde ses valeurs ; il ne perd plus ce qu'il ignorait.
 *
 * Volontairement limité aux MÉTADONNÉES : fusionner les messages des deux côtés
 * ressusciterait ceux qu'une suppression a retirés, ce que la mécanique de
 * `clearMessages` existe précisément pour empêcher.
 */
function completerLesMetadonneesDeChat(
  choisi: ProjectIdeMemory,
  premier: ProjectIdeMemory | undefined,
  second: ProjectIdeMemory | undefined,
): ProjectIdeMemory {
  const metadonnees = { ...premier?.chat?.metadata, ...second?.chat?.metadata, ...choisi.chat?.metadata };

  if (Object.keys(metadonnees).length === 0) {
    return choisi;
  }

  return { ...choisi, chat: { ...choisi.chat, metadata: metadonnees } };
}

function newerMemory(first: ProjectIdeMemory | undefined, second: ProjectIdeMemory | undefined) {
  if (!first) {
    return second ?? {};
  }

  if (!second) {
    return first;
  }

  const firstUpdated = first.updatedAt ? Date.parse(first.updatedAt) : 0;
  const secondUpdated = second.updatedAt ? Date.parse(second.updatedAt) : 0;

  return secondUpdated > firstUpdated ? second : first;
}

export function clearProjectIdeMemoryCacheForTest(projectId?: string, workspaceId?: string) {
  if (projectId) {
    const id = scopeKey(projectId, workspaceId);
    owners.delete(id);
    memoryCache.delete(id);
    pendingSaves.delete(id);
    pendingDirty.delete(id);
    crossTabListeners.delete(id);
    versionByProject.delete(id);
    acknowledgedMessages.delete(id);
    blockedChats.delete(id);
    unseenHistory.delete(id);
    scopeEndpoints.delete(id);

    const debounced = pendingDebouncedSaves.get(id);

    if (debounced) {
      clearTimeout(debounced.timer);
      pendingDebouncedSaves.delete(id);
    }

    return;
  }

  owners.clear();
  memoryCache.clear();
  pendingSaves.clear();
  pendingDirty.clear();
  crossTabListeners.clear();
  versionByProject.clear();
  acknowledgedMessages.clear();
  blockedChats.clear();
  unseenHistory.clear();
  scopeEndpoints.clear();

  for (const entry of pendingDebouncedSaves.values()) {
    clearTimeout(entry.timer);
  }

  pendingDebouncedSaves.clear();
  saveDebounceMs = DEFAULT_SAVE_DEBOUNCE_MS;
  entreesFaisantAutorite.clear();
}

/**
 * Override the network-save debounce window. Intended for tests so they can
 * collapse the debounce to zero (or assert on its value); production callers
 * should not use this.
 */
export function setProjectIdeMemorySaveDebounceMsForTest(ms: number) {
  saveDebounceMs = ms;
}

/**
 * Tests-only override of the document-unloading flag that toggles `keepalive`
 * on the save PUT. In production this is set by the pagehide / beforeunload /
 * visibilitychange→hidden listeners; exposed here so specs can exercise the
 * keepalive path without simulating a full DOM lifecycle teardown.
 */
export function setProjectIdeMemoryUnloadingForTest(value: boolean) {
  documentUnloading = value;
}

/** The last authenticated IDE revision for this exact scope, also used for If-Match. */
export function getProjectIdeMemoryVersion(projectId: string, workspaceId?: string): number | undefined {
  return versionByProject.get(scopeKey(projectId, workspaceId));
}

export const getProjectIdeMemoryVersionForTest = getProjectIdeMemoryVersion;

function parseEtagHeader(header: string | null | undefined): number | undefined {
  if (!header) {
    return undefined;
  }

  const stripped = header.replace(/^W\//, '').replace(/"/g, '').trim();
  const parsed = Number.parseInt(stripped, 10);

  return Number.isFinite(parsed) ? parsed : undefined;
}

/*
 * The real `fetch` Response always has a `Headers` instance, but the unit
 * tests can provide plain response objects that omit `headers`. We tolerate
 * that here instead of forcing every existing test double to grow a headers shim.
 */
function readResponseHeader(response: Response, name: string): string | null {
  const headers = (response as { headers?: { get?: (name: string) => string | null } }).headers;

  if (!headers || typeof headers.get !== 'function') {
    return null;
  }

  return headers.get(name) ?? null;
}

/**
 * Un échec temporaire mérite un nouvel essai ; une réponse d'autorité, non.
 *
 * On réessaie une coupure (abandon sur échéance, erreur réseau) et une panne
 * serveur (5xx). On ne réessaie PAS un 4xx : le serveur a répondu, et il a
 * répondu non.
 */
function estUnEchecTemporaire(erreur: unknown): boolean {
  if (erreur instanceof Error && (erreur.name === 'AbortError' || erreur.name === 'TypeError')) {
    return true;
  }

  const statut = (erreur as { status?: number } | null)?.status;

  return typeof statut === 'number' && statut >= 500;
}

function patienter(delaiMs: number): Promise<void> {
  return new Promise((resoudre) => setTimeout(resoudre, delaiMs));
}

async function fetchProjectIdeMemory(
  endpoint: string,
  echeanceMs: number = PROJECT_IDE_MEMORY_LOAD_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), echeanceMs);

  try {
    return await fetch(endpoint, {
      credentials: 'include',
      headers: { accept: 'application/json' },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }
}

export function subscribeProjectIdeMemory(
  projectId: string,
  listener: (memory: ProjectIdeMemory) => void,
  workspaceId?: string,
) {
  installStorageListenerOnce();

  const id = scopeKey(projectId, workspaceId);

  let listeners = crossTabListeners.get(id);

  if (!listeners) {
    listeners = new Set();
    crossTabListeners.set(id, listeners);
  }

  listeners.add(listener);

  return () => {
    listeners?.delete(listener);

    if (listeners && listeners.size === 0) {
      crossTabListeners.delete(id);
    }
  };
}

function notifyCrossTabListeners(scope: string, memory: ProjectIdeMemory) {
  const listeners = crossTabListeners.get(scope);

  if (!listeners) {
    return;
  }

  for (const listener of listeners) {
    try {
      listener(memory);
    } catch (error) {
      console.error('projectIdeMemory listener failed', error);
    }
  }
}

let lifecycleListenersInstalled = false;

function installLifecycleFlushListenersOnce() {
  if (lifecycleListenersInstalled || typeof globalThis === 'undefined' || typeof globalThis.window === 'undefined') {
    return;
  }

  lifecycleListenersInstalled = true;

  /*
   * Phase 0 #4 — fire any pending debounced save when the tab goes
   * background or is being unloaded so we never drop state because the
   * 1.5 s debounce window outlived the page. visibilitychange covers the
   * "tab inactive / pwa minimised" case; pagehide covers iOS Safari
   * cleanly; beforeunload covers desktop browser close + nav.
   */
  const flushAll = () => {
    /*
     * Mark the document as unloading so persistWithRetry sends the PUT with
     * `keepalive: true` (or via sendBeacon for oversized bodies). Without this
     * the browser aborts the outstanding non-keepalive fetch during teardown
     * and the final debounced save is dropped — the exact data-loss these
     * listeners exist to prevent.
     */
    documentUnloading = true;
    void flushProjectIdeMemorySaves();
  };

  const onVisibilityChange = () => {
    if (globalThis.document?.visibilityState === 'hidden') {
      flushAll();
    }
  };

  globalThis.window.addEventListener('visibilitychange', onVisibilityChange);
  globalThis.window.addEventListener('pagehide', flushAll);
  globalThis.window.addEventListener('beforeunload', flushAll);
}

function installStorageListenerOnce() {
  if (storageListenerInstalled || typeof globalThis === 'undefined' || typeof globalThis.window === 'undefined') {
    return;
  }

  storageListenerInstalled = true;
  installLifecycleFlushListenersOnce();
  globalThis.window.addEventListener('storage', (event) => {
    if (!event.key || !event.key.startsWith(`${PROJECT_IDE_MEMORY_STORAGE_PREFIX}:`) || !event.newValue) {
      return;
    }

    /*
     * The slice yields the scope key — bare projectId for legacy entries,
     * `workspace:<workspaceId>` for the workspace-isolated variant. Both flow
     * through the same cache and listener registry so cross-tab updates land
     * regardless of which endpoint produced the write.
     */
    const scope = event.key.slice(PROJECT_IDE_MEMORY_STORAGE_PREFIX.length + 1);

    try {
      const parsed = JSON.parse(event.newValue) as ProjectIdeMemory;

      if (!parsed || typeof parsed !== 'object') {
        return;
      }

      const previous = memoryCache.get(scope);
      const next = newerMemory(previous, parsed);

      if (next === previous) {
        return;
      }

      memoryCache.set(scope, next);
      notifyCrossTabListeners(scope, next);
    } catch (error) {
      console.error('projectIdeMemory cross-tab parse failed', error);
    }
  });
}

export async function getProjectIdeMemory(
  projectId: string,
  workspaceId?: string,
  load?: { viewerId: string },
): Promise<ProjectIdeMemory> {
  if (load && load.viewerId !== historyViewer()) {
    throw chatConflictError();
  }

  const id = scopeKey(projectId, workspaceId);
  const endpoint = scopeEndpoint(projectId, workspaceId);
  scopeEndpoints.set(id, endpoint);

  const cached = memoryCache.get(id);

  if (cached && entreesFaisantAutorite.has(id) && (!load || pendingDirty.has(id))) {
    return cached;
  }

  /*
   * BUG-PANEL-PERF-004 — `memoryCache` n'est rempli qu'à l'ARRIVÉE de la
   * réponse. Les neuf sites d'appel de cette fonction montent ensemble à
   * l'ouverture de l'IDE : tous manquaient le cache avant que le premier ait
   * répondu, et chacun émettait sa propre requête. Mesuré en production :
   * 9 GET `ide-state` pour UNE ouverture à froid.
   *
   * La déduplication est posée APRÈS la lecture du cache : une entrée déjà
   * faisant autorité continue de répondre sans réseau, c'est seulement le
   * chargement qui est mutualisé.
   */
  return ideMemoryInFlight.run(id, () => chargerMemoireProjet(id, endpoint));
}

async function chargerMemoireProjet(id: string, endpoint: string): Promise<ProjectIdeMemory> {
  const localMemory = readLocalProjectIdeMemory(id);

  /*
   * Une seule tentative quand un repli local existe : on préfère afficher tout
   * de suite ce qu'on a plutôt que faire patienter. Sans repli — le premier
   * chargement d'Avi sur son téléphone — abandonner au bout de cinq secondes
   * laisse la page DÉFINITIVEMENT vide, alors on insiste.
   */
  const echeances = localMemory ? [PROJECT_IDE_MEMORY_LOAD_TIMEOUT_MS] : PROJECT_IDE_MEMORY_LOAD_DEADLINES_MS;

  for (let essai = 0; essai < echeances.length; essai += 1) {
    try {
      return await lireUneFois(id, endpoint, localMemory, echeances[essai]);
    } catch (error) {
      if (localMemory) {
        memoryCache.set(id, localMemory);

        return localMemory;
      }

      const dernierEssai = essai === echeances.length - 1;

      if (dernierEssai || !estUnEchecTemporaire(error)) {
        throw error;
      }

      await patienter(PROJECT_IDE_MEMORY_LOAD_RETRY_DELAYS_MS[essai] ?? 0);
    }
  }

  /* Inatteignable : la boucle sort toujours par un retour ou un jet. */
  throw Object.assign(new Error(), { code: 'PROJECT_IDE_MEMORY_LOAD_FAILED' });
}

async function lireUneFois(
  id: string,
  endpoint: string,
  localMemory: ProjectIdeMemory | undefined,
  echeanceMs: number,
): Promise<ProjectIdeMemory> {
  {
    const response = await fetchProjectIdeMemory(endpoint, echeanceMs);

    if (PROJECT_IDE_MEMORY_AUTH_STATUSES.has(response.status)) {
      /* Le serveur a répondu — refuser est une réponse : on ne le redemandera pas. */
      const memory = localMemory ?? {};
      entreesFaisantAutorite.add(id);
      memoryCache.set(id, memory);
      versionByProject.delete(id);
      acknowledgedMessages.delete(id);

      if (!owners.has(id)) {
        blockedChats.delete(id);
        unseenHistory.delete(id);
      }

      return memory;
    }

    if (!response.ok) {
      throw Object.assign(new Error(), { code: 'PROJECT_IDE_MEMORY_LOAD_FAILED', status: response.status });
    }

    const payload = (await response.json()) as IdeStateEnvelope;
    const owner = owners.get(id);

    if (owner && !owner.workspaceId && payload.ideState?.projectId && payload.ideState.projectId !== owner.projectId) {
      throw new Error(getPersistenceRuntimeCopy()['persistence.ide.concurrentChange']);
    }

    const version = parseEtagHeader(readResponseHeader(response, 'etag')) ?? payload.ideState?.version;
    const currentVersion = versionByProject.get(id);
    const current = memoryCache.get(id);

    /*
     * A history reload can finish after a PUT. Keep the acknowledged revision,
     * transcript baseline and any newer local edits together.
     */
    if (current && typeof version === 'number' && currentVersion !== undefined && version < currentVersion) {
      return current;
    }

    const serverMemory = payload.ideState?.state ?? {};

    // Never attach a local transcript or its metadata to a different server thread.
    if (
      owner &&
      (serverMemory.chat?.id !== localMemory?.chat?.id ||
        serverMemory.chat?.metadata?.aiConversationId !== localMemory?.chat?.metadata?.aiConversationId)
    ) {
      /*
       * useChatHistory supplies project:<id> when the server omitted chat.id.
       * Only recover the extra messages after an unchanged, nonempty prefix.
       * Keep server metadata and the actual server baseline for future conflicts.
       */
      const remote = serverMemory.chat;
      const local = localMemory?.chat;
      const conversation = remote?.metadata?.aiConversationId;

      const continuation =
        !owner.workspaceId &&
        remote?.id === undefined &&
        local?.id === `project:${owner.projectId}` &&
        conversation &&
        conversation === local.metadata?.aiConversationId &&
        Array.isArray(remote.messages) &&
        remote.messages.length > 0 &&
        Array.isArray(local.messages) &&
        local.messages.length > remote.messages.length &&
        remote.messages.every((message, index) => sameMessage(message, local.messages?.[index]));

      localMemory = localMemory && {
        ...localMemory,
        chat: continuation ? { ...remote, id: local.id, messages: local.messages } : remote,
      };
    }

    acknowledgedMessages.set(id, serverMemory.chat?.messages ?? []);

    const memory = completerLesMetadonneesDeChat(newerMemory(serverMemory, localMemory), serverMemory, localMemory);

    if (typeof version === 'number' && Number.isFinite(version)) {
      versionByProject.set(id, version);
    }

    entreesFaisantAutorite.add(id);
    memoryCache.set(id, memory);
    writeLocalProjectIdeMemory(id, memory);

    return memory;
  }
}

/**
 * Sprint 3/4 — composer palette MRU. We keep the lists short so they
 * stay snappy in the fuzzy boost and don't bloat the persisted JSON.
 */
export const PALETTE_RECENT_LIMIT = 20;

function pushMruEntry(list: string[] | undefined, entry: string): string[] {
  const cleaned = (list ?? []).filter((existing) => existing !== entry);
  cleaned.unshift(entry);

  return cleaned.slice(0, PALETTE_RECENT_LIMIT);
}

/**
 * Record a file the user selected in the @-mentions palette so the
 * next palette open prioritises it.
 */
export function recordMentionedFile(projectId: string, filePath: string, workspaceId?: string): Promise<void> {
  const cached = memoryCache.get(scopeKey(projectId, workspaceId));
  const next = pushMruEntry(cached?.ui?.recentMentionedFilePaths, filePath);

  return saveProjectIdeMemory(projectId, { ui: { recentMentionedFilePaths: next } }, workspaceId);
}

/**
 * Record a slash command id the user executed so the next palette
 * open prioritises it.
 */
export function recordSlashCommand(projectId: string, commandId: string, workspaceId?: string): Promise<void> {
  const cached = memoryCache.get(scopeKey(projectId, workspaceId));
  const next = pushMruEntry(cached?.ui?.recentSlashCommandIds, commandId);

  return saveProjectIdeMemory(projectId, { ui: { recentSlashCommandIds: next } }, workspaceId);
}

export function saveProjectIdeMemory(
  projectId: string,
  patch: ProjectIdeMemory,
  workspaceId?: string,
  origin?: { viewerId?: string; conversationId?: string },
): Promise<void> {
  installLifecycleFlushListenersOnce();

  const id = scopeKey(projectId, workspaceId);
  scopeEndpoints.set(id, scopeEndpoint(projectId, workspaceId));

  if (origin && historyViewer() && origin.viewerId !== historyViewer()) {
    return Promise.reject(chatConflictError());
  }

  const existing = memoryCache.get(id) ?? {};

  if (blockedChats.has(id) && patch.chat) {
    return Promise.reject(chatConflictError());
  }

  const pending = pendingDirty.get(id);
  const original = pending && (rendererPatch.get(pending) ?? pending);

  // Bind before debounce. A later UI-only patch inherits the original destination.
  const previousTarget = original && recoveryTargets.get(original);
  const active = recoveryFor(id);
  const conversation = patch.chat?.metadata?.aiConversationId;

  if (patch.chat?.messages) {
    if (
      (origin && active && (origin.viewerId !== active.viewerId || origin.conversationId !== active.conversationId)) ||
      (active?.viewerId && conversation && conversation !== active.conversationId)
    ) {
      return Promise.reject(chatConflictError());
    }

    if (original?.chat?.messages && previousTarget !== active) {
      blockedChats.add(id);
      pendingDirty.delete(id);
      previousTarget?.recover(original.chat);
      active?.recover(patch.chat);

      return Promise.reject(chatConflictError());
    }
  }

  /*
   * Terminal staging may beat a delayed sampler even without a 412. Compare
   * only with this renderer's pending/acknowledged messages, never storage.
   */
  if (patch.chat?.messages?.length) {
    const known = new Map(acknowledgedMessages.get(id)?.map((message) => [message.id, message]));

    for (const message of original?.chat?.messages ?? []) {
      known.set(message.id, message);
    }

    const messages = patch.chat.messages.map((message) => {
      const saved = known.get(message.id);

      return saved && continuation(message, saved) ? saved : message;
    });
    patch = { ...patch, chat: { ...patch.chat, messages } };
  }

  const requested = memoryForServerSave(existing, patch, original);
  const target = original?.chat?.messages ? previousTarget : active;

  if (requested.chat?.messages && target) {
    /*
     * Reset clears the old metadata, archives the thread with an empty
     * replacement, then supplies the new id before React remounts the observer.
     * Never transfer a turn or an ordinary metadata change.
     */
    const reset = original && resetDestinations.get(original);
    const nextId = requested.chat.metadata?.aiConversationId;

    if (
      nextId &&
      requested.chat.clearMessages &&
      requested.chat.messages.length === 0 &&
      (reset === nextId ||
        (conversation === nextId &&
          nextId !== target.conversationId &&
          original?.chat?.clearMessages &&
          original.chat.messages?.length === 0 &&
          original.chat.metadata &&
          !original.chat.metadata.aiConversationId))
    ) {
      resetDestinations.set(requested, nextId);
    }

    /*
     * The first conversation id can arrive on either side of the observer
     * remount. Only the pending, unassigned greeting may follow it.
     */
    const greeting = original?.chat?.messages;
    const baseline = acknowledgedMessages.get(id);

    const firstAssignment =
      conversation &&
      (active === target || active?.conversationId === conversation) &&
      !patch.chat?.messages &&
      target.conversationId === undefined &&
      original?.chat?.metadata?.aiConversationId === undefined &&
      existing.chat?.metadata?.aiConversationId === undefined &&
      greeting?.length === 1 &&
      greeting[0].id &&
      greeting[0].role === 'assistant' &&
      (!baseline?.length || (baseline.length === 1 && sameMessage(baseline[0], greeting[0])));

    if (
      nextId &&
      target.viewerId &&
      pendingDebouncedSaves.has(id) &&
      requested.chat.messages.length === 1 &&
      (firstAssignment || (!patch.chat?.messages && original && firstDestinations.get(original) === nextId))
    ) {
      firstDestinations.set(requested, nextId);
    }

    recoveryTargets.set(requested, target);

    if (
      active &&
      firstDestinations.has(requested) &&
      active.conversationId === nextId &&
      active.viewerId === target.viewerId
    ) {
      recoveryTargets.set(requested, active);
      firstDestinations.delete(requested);
    }
  }

  const unseen = unseenHistory.get(id);

  if (unseen && requested.chat?.messages) {
    try {
      patch = rebaseChatAutosave(id, requested, unseen);
    } catch (error) {
      return Promise.reject(error);
    }
  }

  const next = mergeProjectIdeMemory(existing, patch);

  if (
    !patch.chat?.clearMessages &&
    JSON.stringify(existing.ui) === JSON.stringify(next.ui) &&
    JSON.stringify(existing.chat) === JSON.stringify(next.chat)
  ) {
    return pendingDebouncedSaves.get(id)?.promise ?? pendingSaves.get(id) ?? Promise.resolve();
  }

  /*
   * Make the chat REPLACE flag sticky across the debounce window: if an earlier
   * coalesced save already queued `clearMessages` for this scope, carry it onto
   * the new dirty payload so a follow-up ordinary chat save can't downgrade the
   * pending PUT from a replace to a union-merge (data-loss on rewind/delete).
   */
  const dirty = memoryForServerSave(next, patch, unseen && requested.chat?.messages ? undefined : pending);
  rendererPatch.set(dirty, requested);
  memoryCache.set(id, next);
  writeLocalProjectIdeMemory(id, next);
  pendingDirty.set(id, dirty);

  /*
   * If the debounce window is 0 (tests / shutdown override), preserve the
   * original synchronous behaviour: chain the PUT immediately so callers
   * `await`-ing the save still observe the network result.
   */
  if (saveDebounceMs <= 0) {
    const previous = pendingSaves.get(id) ?? Promise.resolve();
    const save = previous.catch(() => undefined).then(() => persistWithRetry(id));
    pendingSaves.set(id, save);

    return save;
  }

  const existingEntry = pendingDebouncedSaves.get(id);

  if (existingEntry) {
    clearTimeout(existingEntry.timer);
    existingEntry.timer = setTimeout(() => runDebouncedSave(id), saveDebounceMs);

    return existingEntry.promise;
  }

  let resolveFn!: () => void;
  let rejectFn!: (error: unknown) => void;

  const promise = new Promise<void>((resolve, reject) => {
    resolveFn = resolve;
    rejectFn = reject;
  });

  const entry: DebouncedSaveEntry = {
    timer: setTimeout(() => runDebouncedSave(id), saveDebounceMs),
    promise,
    resolve: resolveFn,
    reject: rejectFn,
  };
  pendingDebouncedSaves.set(id, entry);

  return promise;
}

function runDebouncedSave(scope: string) {
  const entry = pendingDebouncedSaves.get(scope);

  if (!entry) {
    return;
  }

  pendingDebouncedSaves.delete(scope);

  const previous = pendingSaves.get(scope) ?? Promise.resolve();
  const save = previous.catch(() => undefined).then(() => persistWithRetry(scope));
  pendingSaves.set(scope, save);

  save.then(
    () => entry.resolve(),
    (error) => entry.reject(error),
  );
}

/**
 * Fire pending debounced saves immediately. Returns a promise that resolves
 * once every flushed PUT has settled. Use this from beforeunload handlers and
 * tests where the 5 s debounce window would otherwise discard data.
 */
export async function flushProjectIdeMemorySaves(projectId?: string, workspaceId?: string): Promise<void> {
  const ids = projectId ? [scopeKey(projectId, workspaceId)] : Array.from(pendingDebouncedSaves.keys());

  const promises: Promise<void>[] = [];

  for (const id of ids) {
    const entry = pendingDebouncedSaves.get(id);

    if (!entry) {
      continue;
    }

    clearTimeout(entry.timer);
    promises.push(entry.promise);
    runDebouncedSave(id);
  }

  await Promise.allSettled(promises);
}

/**
 * UTF-8 byte length of a string. Used to decide whether an unload-time PUT body
 * fits inside the keepalive size budget. Falls back to a char-count estimate
 * when TextEncoder is unavailable (it is in all browsers and Node ≥ 11).
 */
function byteLength(value: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(value).length;
  }

  // Conservative upper bound: assume worst-case multi-byte chars.
  return value.length * 3;
}

type Chat = NonNullable<ProjectIdeMemory['chat']>;

/*
 * A panel-only PUT can obtain a newer ETag without the renderer seeing
 * the corresponding messages. Its next chat write still needs reconciliation.
 */
const unseenHistory = new Map<string, ProjectIdeMemory>();
const blockedChats = new Set<string>();
type RecoverChat = (draft: Chat, confirmedUserIds?: ReadonlySet<string>) => void;
type RecoveryTarget = { viewerId?: string; conversationId?: string; recover: RecoverChat };

const recoveryListeners = new Map<string, RecoveryTarget>();
const recoveryTargets = new WeakMap<ProjectIdeMemory, RecoveryTarget>();
const firstDestinations = new WeakMap<ProjectIdeMemory, string>();
const resetDestinations = new WeakMap<ProjectIdeMemory, string>();

function recoveryFor(scope: string) {
  const owner = owners.get(scope);
  const listener = recoveryListeners.get(owner?.projectId ?? scope);

  return owner && (owner.workspaceId || owner.viewer !== listener?.viewerId) ? undefined : listener;
}

export function observeChatConflict(
  projectId: string,
  recover: RecoverChat,
  viewerId?: string,
  conversationId?: string,
) {
  const target = { viewerId, conversationId, recover };
  recoveryListeners.set(projectId, target);

  // Only an unsent greeting or explicit reset can follow its exact destination.
  if (viewerId && viewerId === historyViewer() && conversationId) {
    const scope = scopeKey(projectId);
    const pending = pendingDirty.get(scope);
    const requested = pending && rendererPatch.get(pending);

    if (
      requested &&
      pendingDebouncedSaves.has(scope) &&
      recoveryTargets.get(requested)?.viewerId === viewerId &&
      (firstDestinations.get(requested) === conversationId ||
        (versionByProject.has(scope) && resetDestinations.get(requested) === conversationId))
    ) {
      recoveryTargets.set(requested, target);
      resetDestinations.delete(requested);
      firstDestinations.delete(requested);
    }
  }

  return () => {
    if (recoveryListeners.get(projectId) === target) {
      recoveryListeners.delete(projectId);
    }
  };
}

function refuseChatWrite(
  scope: string,
  draft: Chat,
  snapshot: ProjectIdeMemory,
  directReceipt: boolean,
  target?: RecoveryTarget,
) {
  blockedChats.add(scope);
  pendingDirty.delete(scope);
  unseenHistory.delete(scope);

  if (target === recoveryFor(scope)) {
    memoryCache.set(scope, snapshot);
    writeLocalProjectIdeMemory(scope, snapshot);
  }

  const recover = target?.recover;

  const recovery = {
    ...draft,
    firstProjectIdea:
      draft.firstProjectIdea ??
      (draft.id === snapshot.chat?.id && draft.metadata?.aiConversationId === snapshot.chat?.metadata?.aiConversationId
        ? snapshot.chat?.firstProjectIdea
        : undefined),
  };

  const server = snapshot.chat;
  const conversationId = draft.metadata?.aiConversationId;

  // Only a direct 412 can attest the IDE bytes. unseenHistory may include local merges.
  if (
    directReceipt &&
    typeof draft.id === 'string' &&
    draft.id.trim() &&
    server &&
    draft.id === server.id &&
    typeof conversationId === 'string' &&
    conversationId.trim() &&
    conversationId === server.metadata?.aiConversationId &&
    Array.isArray(server.messages)
  ) {
    const confirmed = new Set<string>();
    const local = draft.messages ?? [];
    const remote = server.messages;

    for (const message of local) {
      if (message.role !== 'user' || typeof message.id !== 'string' || !message.id.trim()) {
        continue;
      }

      const matches = remote.filter((item) => item?.id === message.id);

      if (
        matches.length === 1 &&
        sameMessage(message, matches[0]) &&
        local.filter((item) => item.id === message.id).length === 1
      ) {
        confirmed.add(message.id);
      }
    }

    if (confirmed.size) {
      recover?.(recovery, confirmed);
    } else {
      recover?.(recovery);
    }
  } else {
    recover?.(recovery);
  }

  return chatConflictError();
}

function chatConflictError() {
  return Object.assign(new Error(getPersistenceRuntimeCopy()['persistence.ide.chatConflict']), { status: 412 });
}

/*
 * Keep the renderer snapshot distinct from the wire snapshot. A successful
 * merge does not mean React has seen the other tab's edits. Using the merged
 * list as the renderer's base would turn the next sample into a deletion.
 */
const rendererPatch = new WeakMap<ProjectIdeMemory, ProjectIdeMemory>();

/*
 * IDE state is JSON. Dates arrive as strings after a round trip, and the
 * server can return object keys in a different order.
 */
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date);
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true;
  }

  if (a instanceof Date || b instanceof Date) {
    return JSON.stringify(a) === JSON.stringify(b);
  }

  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((value, index) => sameValue(value, b[index]));
  }

  if (!record(a) || !record(b)) {
    return false;
  }

  return [...new Set([...Object.keys(a), ...Object.keys(b)])].every((key) => sameValue(a[key], b[key]));
}

function sameMessage(message: Message, other?: Message) {
  return Boolean(message.id && other && sameValue(message, other));
}

const incompatible = Symbol('incompatible');

/*
 * Omission relative to a known base is a deletion. Arrays such as attachments
 * are atomic: unioning a removed file back in would undo an intentional edit.
 */
function mergeValue(base: unknown, local: unknown, remote: unknown): unknown {
  if (sameValue(local, remote) || sameValue(base, remote)) {
    return local;
  }

  if (sameValue(base, local)) {
    return remote;
  }

  if (!record(local) || !record(remote) || (base !== undefined && !record(base))) {
    return incompatible;
  }

  const result: Record<string, unknown> = Object.create(null);

  for (const key of new Set([...Object.keys(local), ...Object.keys(remote)])) {
    const value = mergeValue(base?.[key], local[key], remote[key]);

    if (value === incompatible) {
      return incompatible;
    }

    if (value !== undefined) {
      result[key] = value;
    }
  }

  return result;
}

function reconcileMessage(original: Message | undefined, local: Message, remote: Message): Message | undefined {
  if (local.role !== remote.role || (original && local.role !== original.role)) {
    return undefined;
  }

  const advanced = continuation(local, remote) ? remote : continuation(remote, local) ? local : undefined;

  /*
   * AI SDK regenerates revisionId on each SWR render. It is a rendering
   * nonce, independent of the IDE ETag. Align only this nonce for identical
   * or advancing assistant text, still comparing every other field below.
   */
  if (local.role === 'assistant' && (advanced || local.content === remote.content)) {
    const revision = (message: Message) => (message as Message & { revisionId?: string }).revisionId;
    const revisionId = (advanced && revision(advanced)) ?? revision(remote) ?? revision(local);

    if (revisionId !== undefined) {
      const aligned = { revisionId };
      local = { ...local, ...aligned };
      remote = { ...remote, ...aligned };
    }
  }

  if (!advanced) {
    const merged = mergeValue(original, local, remote);
    return merged === incompatible ? undefined : (merged as Message);
  }

  /*
   * The SDK also stores the streamed text in parts. Only advance the text
   * representation automatically. Other fields still need a three-way merge.
   */
  const progress = (message: Message) => {
    const parts = message.parts;

    if (!parts || !advanced.parts) {
      return { ...message, content: advanced.content };
    }

    const nonText = (items: NonNullable<Message['parts']>) => items.filter((part) => part.type !== 'text');

    return {
      ...message,
      content: advanced.content,
      parts: sameValue(nonText(parts), nonText(advanced.parts)) ? advanced.parts : parts,
    };
  };

  const merged = mergeValue(original, progress(local), progress(remote));

  return merged === incompatible ? undefined : (merged as Message);
}

function continuation(short: Message, long: Message) {
  return (
    short.id &&
    short.id === long.id &&
    short.role === 'assistant' &&
    long.role === 'assistant' &&
    typeof short.content === 'string' &&
    typeof long.content === 'string' &&
    long.content.length > short.content.length &&
    long.content.startsWith(short.content) &&
    !short.annotations?.some(
      (annotation) =>
        annotation && typeof annotation === 'object' && 'type' in annotation && annotation.type === 'streamTerminal',
    )
  );
}

function rebaseChatAutosave(
  scope: string,
  dirty: ProjectIdeMemory,
  remote: ProjectIdeMemory,
  directReceipt = false,
): ProjectIdeMemory {
  const chat = dirty.chat;
  const local = chat?.messages;
  const base = acknowledgedMessages.get(scope);
  const server = remote.chat;
  const current = server?.messages ?? [];

  if (!chat || !local) {
    return dirty;
  }

  const conflict = () => refuseChatWrite(scope, chat, remote, directReceipt, recoveryTargets.get(dirty));

  if (
    (chat.id && server?.id && chat.id !== server.id) ||
    (chat.metadata?.aiConversationId &&
      server?.metadata?.aiConversationId &&
      chat.metadata.aiConversationId !== server.metadata.aiConversationId)
  ) {
    throw conflict();
  }

  // A first save can lack a baseline, but a mismatched server thread still conflicts.
  if (!base) {
    return dirty;
  }

  const previous = new Map(base.map((message) => [message.id, message]));
  const incoming = new Map(local.map((message) => [message.id, message]));
  const onServer = new Map(current.map((message) => [message.id, message]));
  const full = chat.clearMessages;
  const removed = full && base.some((message) => !incoming.has(message.id));
  const unseen = current.filter((message) => message.id && !previous.has(message.id) && !incoming.has(message.id));

  if (removed && unseen.length) {
    throw conflict();
  }

  if (full) {
    for (const original of base) {
      const stored = onServer.get(original.id);

      if (stored && !incoming.has(original.id) && !sameMessage(original, stored)) {
        throw conflict();
      }
    }
  }

  const messages: Message[] = [];

  for (const next of local) {
    const original = previous.get(next.id);
    const stored = onServer.get(next.id);

    if (!stored) {
      if (!original) {
        messages.push(next);
      } else if (!sameMessage(original, next)) {
        throw conflict();
      }

      continue;
    }

    const merged = reconcileMessage(original, next, stored);

    if (!merged) {
      throw conflict();
    }

    messages.push(merged);
  }

  if (full && unseen.length) {
    /*
     * Keep the server order around common IDs. Insert independent local turns
     * after remote ones, including the first race from an empty chat.
     */
    const retained = new Map(messages.map((message) => [message.id, message]));

    const ordered = current.flatMap((message) => {
      const localMessage = retained.get(message.id);

      if (localMessage) {
        return [localMessage];
      }

      return message.id && !previous.has(message.id) ? [message] : [];
    });

    /*
     * The renderer may finish a shared prompt after another tab started
     * its own turn. Keep the completion with its prompt.
     */
    for (const [index, message] of messages.entries()) {
      if (onServer.has(message.id)) {
        continue;
      }

      const parent = messages[index - 1];

      if (message.role === 'assistant' && parent?.role === 'user' && onServer.has(parent.id)) {
        ordered.splice(ordered.indexOf(parent) + 1, 0, message);
      } else {
        ordered.push(message);
      }
    }

    if (local.length < current.length && local.every((message, index) => sameMessage(message, current[index]))) {
      const patch = { ...chat };
      delete patch.clearMessages;
      delete patch.messages;
      delete patch.archivedMessages;
      delete patch.metadata;
      delete patch.description;
      delete patch.urlId;

      return { ...dirty, chat: patch };
    }

    return { ...dirty, chat: { ...chat, messages: ordered } };
  }

  return { ...dirty, chat: { ...chat, messages } };
}

async function persistWithRetry(scope: string): Promise<void> {
  let lastError: unknown;

  /*
   * scopeEndpoints is populated by every save/get call before we end up here.
   * If a flush is somehow triggered for a scope we never registered we fall
   * back to the legacy project endpoint so we don't drop the write entirely.
   */
  const endpoint =
    scopeEndpoints.get(scope) ??
    (scope.startsWith('workspace:')
      ? `/api/workspaces/${encodeURIComponent(scope.slice('workspace:'.length))}/ide-state`
      : `/api/projects/${encodeURIComponent(scope)}/ide-state`);

  for (let attempt = 0; attempt <= SAVE_RETRY_DELAYS_MS.length; attempt += 1) {
    const dirty = pendingDirty.get(scope);

    if (!dirty) {
      return;
    }

    const outgoing = rendererPatch.get(dirty) ?? dirty;
    const owner = recoveryTargets.get(outgoing);
    const mounted = recoveryFor(scope);

    const destination = owners.get(scope);

    if (destination && destination.viewer !== historyViewer()) {
      if (outgoing.chat?.messages) {
        blockedChats.add(scope);
        owner?.recover(outgoing.chat);
      }

      pendingDirty.delete(scope);
      throw chatConflictError();
    }

    if (
      outgoing.chat?.messages &&
      owner !== mounted &&
      (mounted ||
        attempt > 0 ||
        firstDestinations.has(outgoing) ||
        resetDestinations.has(outgoing) ||
        (owner?.viewerId && recoveryListeners.size > 0))
    ) {
      blockedChats.add(scope);
      pendingDirty.delete(scope);
      owner?.recover(outgoing.chat);
      throw chatConflictError();
    }

    /*
     * Phase 0 #4 — send the last-known server version as `If-Match`.
     * A concurrent writer that bumped the version on the server will
     * trigger a 412; we handle that below by adopting the server's
     * current state and looping with the fresh version so our local
     * patch still lands instead of being silently dropped.
     */
    const headers: Record<string, string> = {
      accept: 'application/json',
      'content-type': 'application/json',
    };

    const knownVersion = versionByProject.get(scope);

    if (typeof knownVersion === 'number') {
      headers['if-match'] = `"${knownVersion}"`;
    }

    const body = JSON.stringify({ state: dirty });

    /*
     * During document unload (pagehide / beforeunload / tab hidden) a normal
     * fetch is aborted by the browser as soon as the page is torn down, which
     * would drop this final flush. `keepalive: true` lets the request outlive
     * the document so the last debounced IDE-state delta still reaches the
     * server.
     *
     * Keepalive bodies are size-capped (~64 KiB across all in-flight keepalive
     * requests); over that the fetch rejects with a TypeError. We only opt into
     * keepalive when the body fits the budget — for an oversized state we send a
     * plain fetch (same as before this fix), which may be aborted on a hard
     * close but at least still completes on the visibilitychange→hidden path
     * (tab backgrounded but document alive) and is retried/reseeded otherwise.
     * We can't fall back to sendBeacon here because the ide-state endpoints only
     * accept PUT and sendBeacon issues a POST.
     */
    const useKeepalive = documentUnloading && byteLength(body) <= KEEPALIVE_MAX_BODY_BYTES;

    try {
      const response = await fetch(endpoint, {
        method: 'PUT',
        credentials: 'include',
        headers,
        body,
        ...(useKeepalive ? { keepalive: true } : {}),
      });

      if (response.status === 412) {
        /*
         * Another tab/session moved the version forward. Adopt the
         * server's current state from the response body, capture the
         * new version, and immediately retry with `If-Match: <new>`.
         * The server's own merge logic combines our dirty patch with
         * the freshly-fetched state, so no edits are lost.
         */
        let serverEnvelope: IdeStateEnvelope = {};

        try {
          serverEnvelope = (await response.json()) as IdeStateEnvelope;
        } catch {
          serverEnvelope = {};
        }

        const serverVersion = parseEtagHeader(readResponseHeader(response, 'etag')) ?? serverEnvelope.ideState?.version;

        const serverMemory = serverEnvelope.ideState?.state;

        if (
          typeof serverVersion !== 'number' ||
          !Number.isFinite(serverVersion) ||
          !serverMemory ||
          typeof serverMemory !== 'object'
        ) {
          // A missing receipt must not turn a guarded retry into a blind PUT.
          throw new Error(getPersistenceRuntimeCopy()['persistence.ide.concurrentChange']);
        }

        /*
         * A detached editor may still reconcile its own local copy with this
         * response. It cannot retry or install the snapshot in another editor.
         */
        const directReceipt =
          serverEnvelope.ideState?.projectId === (destination?.projectId ?? scope) &&
          serverEnvelope.ideState.version === serverVersion &&
          Number.isSafeInteger(serverVersion) &&
          serverVersion >= 0;

        if (outgoing.chat?.messages && owner !== recoveryFor(scope)) {
          const latest = pendingDirty.get(scope);
          const local = latest && (rendererPatch.get(latest) ?? latest);

          if (local?.chat?.messages && recoveryTargets.get(local) === owner) {
            throw refuseChatWrite(scope, local.chat, serverMemory, directReceipt, owner);
          }

          throw chatConflictError();
        }

        versionByProject.set(scope, serverVersion);

        if (serverMemory) {
          /*
           * Re-merge: take the server's current state as the base and
           * layer our pending local patch back on top. This preserves
           * the user's in-flight edits instead of letting the server
           * silently overwrite them, while still keeping anything the
           * conflicting session added (so a second tab's terminal-open
           * toggle isn't lost when we save a panel resize, for example).
           */
          // A newer save for this project may have arrived while this PUT was in flight.
          const current = pendingDirty.get(scope);

          if (!current) {
            return;
          }

          const snapshot = { chat: serverMemory.chat, ui: serverMemory.ui, updatedAt: serverMemory.updatedAt };

          unseenHistory.set(scope, snapshot);

          const requested = rendererPatch.get(current) ?? current;

          const target = recoveryTargets.get(requested);

          // A detached renderer cannot authorize a retry under the next session.
          if (requested.chat?.messages && target !== recoveryFor(scope)) {
            throw refuseChatWrite(scope, requested.chat, snapshot, directReceipt, target);
          }

          const rebased = rebaseChatAutosave(scope, requested, snapshot, directReceipt);

          const merged = mergeProjectIdeMemory(snapshot, rebased);
          entreesFaisantAutorite.add(scope);
          memoryCache.set(scope, merged);
          writeLocalProjectIdeMemory(scope, merged);

          /*
           * `mergeProjectIdeMemory` strips `chat.clearMessages` (the server only
           * honours it on the wire). If the original `dirty` was an authoritative
           * chat replace (rewind / message-delete), re-attach the flag to the
           * re-PUT payload so the conflict retry still REPLACES the message list
           * instead of silently downgrading to a union-merge — otherwise losing a
           * version race to another tab resurrects the removed messages. The cache
           * keeps the flag-free `merged` so local reads aren't polluted.
           */
          const retry = memoryForServerSave(merged, rebased);
          rendererPatch.set(retry, requested);
          pendingDirty.set(scope, retry);
          notifyCrossTabListeners(scope, merged);
        }

        const conflictError = new Error(getPersistenceRuntimeCopy()['persistence.ide.concurrentChange']);
        (conflictError as { status?: number }).status = 412;
        lastError = conflictError;

        /*
         * Back off before re-PUTting the re-merged state. A `continue` here used to
         * skip the delay at the loop tail, so a sustained conflict (the agent and the
         * IDE both writing ide-state during generation) fired the whole retry budget
         * as back-to-back PUTs in a few ms — worsening the race and exhausting the
         * retries instantly. A short growing delay lets the other writer settle so the
         * next attempt lands with a fresh version.
         */
        const conflictDelay = SAVE_RETRY_DELAYS_MS[attempt] ?? SAVE_RETRY_DELAYS_MS[SAVE_RETRY_DELAYS_MS.length - 1];

        if (conflictDelay !== undefined) {
          await new Promise((resolve) => setTimeout(resolve, Math.min(conflictDelay, 500)));
        }

        continue;
      }

      if (!response.ok) {
        const error = new Error(
          formatPersistenceRuntimeCopy(getPersistenceRuntimeCopy()['persistence.ide.saveFailed'], {
            status: String(response.status),
          }),
        );
        (error as { status?: number }).status = response.status;

        if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) {
          throw error;
        }

        lastError = error;
      } else {
        const newVersion = parseEtagHeader(readResponseHeader(response, 'etag'));

        if (typeof newVersion === 'number') {
          versionByProject.set(scope, newVersion);
        } else {
          try {
            const payload = (await response.clone().json()) as IdeStateEnvelope;
            const payloadVersion = payload.ideState?.version;

            if (typeof payloadVersion === 'number' && Number.isFinite(payloadVersion)) {
              versionByProject.set(scope, payloadVersion);
            }
          } catch {
            // ignore — version stays as-is; next GET will reseed it.
          }
        }

        const requested = rendererPatch.get(dirty) ?? dirty;
        const unseen = unseenHistory.get(scope);

        if (requested.chat?.messages) {
          const base = acknowledgedMessages.get(scope);
          const rendered = mergeMessages(base, requested.chat.messages, requested.chat.clearMessages)!;
          acknowledgedMessages.set(scope, rendered);

          if (unseen) {
            const accepted = mergeProjectIdeMemory(unseen, dirty);
            const stored = accepted.chat?.messages ?? [];

            if (
              stored.length === rendered.length &&
              rendered.every((message, index) => sameMessage(message, stored[index]))
            ) {
              unseenHistory.delete(scope);
            } else {
              unseenHistory.set(scope, accepted);
            }
          }
        }

        if (pendingDirty.get(scope) === dirty) {
          pendingDirty.delete(scope);
        }

        return;
      }
    } catch (error) {
      if (blockedChats.has(scope) && !pendingDirty.has(scope)) {
        throw error;
      }

      lastError = error;
    }

    const delay = SAVE_RETRY_DELAYS_MS[attempt];

    if (delay !== undefined) {
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }

  /*
   * Exhausted the retries on a persistent 412 conflict. The re-merged state is
   * already durably held in localStorage + `pendingDirty`, so the next debounced
   * flush (or the next reopen's reseed) will retry it against a fresh version. A
   * transient version race is NOT a save failure the user must see — throwing it
   * here surfaced as an IDE-breaking error toast / unhandled rejection. Return
   * gracefully instead; genuine non-conflict failures still throw below.
   */
  if (lastError instanceof Error && (lastError as { status?: number }).status === 412) {
    return;
  }

  throw lastError instanceof Error
    ? lastError
    : new Error(getPersistenceRuntimeCopy()['persistence.ide.saveFailedGeneric']);
}
