import { firstIdeaDigest, matchesFirstIdea, type FirstIdeaProvenance } from '~/lib/chat/first-idea-provenance';
/* eslint-disable import/order */
import { useChat } from '@ai-sdk/react';
import type { TextUIPart, FileUIPart, Attachment } from '@ai-sdk/ui-utils';
import { useStore } from '@nanostores/react';
import { useSearchParams } from 'react-router';
import { flushSync } from 'react-dom';
import { generateId, type Message } from 'ai';
import { useAnimate } from 'framer-motion';
import Cookies from 'js-cookie';
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'react-toastify';
import { ConfirmationDialog } from '~/components/ui/Dialog';
import {
  classifySend,
  countResponseCompletions,
  isStreamStalled,
  RESPONSE_COMPLETE_GRACE_MS,
} from '~/lib/chat/composer-send-guard';
import { latestStreamTerminal } from '~/lib/runtime/stream-terminal';
import { processStreamSnapshot } from '~/lib/chat/finalize-stream-message';
import { formatClientAstResidualCopy, getClientAstResidualCopy } from '~/lib/i18n/catalogs/client-ast-residual';
import { formatChatClientCopy, getChatClientCopy } from '~/lib/i18n/catalogs/chat-client';
import {
  caracteresDuFil,
  evenementPersistance,
  type CiblePersistance,
  type EtapePersistance,
} from '~/lib/persistence/journal-persistance';
import { projectAiTranscriptMessages } from './project-ai-transcript-messages';
import { clearComposerDraft, composerDraftScope, readComposerDraft } from './composer-draft';
import { ChatConflictRecovery, type PromptAck } from './ChatConflictRecovery';
import { acceptPromptReceipt } from './prompt-receipt';
import { BaseChat } from './BaseChat';
import { publicMessage } from './public-message';
import { corpsDuMessage } from './corps-du-message';
import { lireChoix } from './choix-de-modele';
import { canAutomaticallyReplayPrompt } from '~/lib/chat/pending-prompt-budget';
import type { ElementInfo } from '~/components/workbench/Inspector';
import { useMessageParser, usePromptEnhancer, useShortcuts } from '~/lib/hooks';
import { useSettings } from '~/lib/hooks/useSettings';
import { chatMetadata, description, useChatHistory } from '~/lib/persistence';
import { getProjectIdeMemory, saveProjectIdeMemory } from '~/lib/persistence/projectIdeMemory';
import { chatStore } from '~/lib/stores/chat';
import { logStore } from '~/lib/stores/logs';
import { useMCPStore } from '~/lib/stores/mcp';
import { streamingState } from '~/lib/stores/streaming';
import { getEcrituresEnAttenteCopy } from '~/lib/i18n/catalogs/ecritures-en-attente';
import { demarrageRefusePourQuotaStore } from '~/lib/runtime/ecritures-en-attente';
import { workbenchStore } from '~/lib/stores/workbench';
import { useRattrapageALaReprise } from '~/lib/hooks/useRattrapageALaReprise';
import { estUneCoupureReseau } from '~/lib/chat/rattrapage-reprise';
import { effacerLeTourEnCours, noterLeTourEnCours, tourInterrompuAReprendre } from '~/lib/chat/tour-en-cours';
import { leTourAEcritDesFichiers, messageDeCommitDuTour, statistiquesDuTour } from '~/components/chat/fin-de-tour';
import {
  consommerPrompt,
  countWorkspaceFiles,
  decidePendingPromptReplay,
  promptRecuperable,
} from '~/lib/runtime/pending-generation';
import { computeRewindTruncation } from '~/utils/chat-rewind';
import {
  DEFAULT_MODEL,
  DEFAULT_PROVIDER,
  MODEL_REGEX,
  PROMPT_COOKIE_KEY,
  PROVIDER_LIST,
  PROVIDER_REGEX,
} from '~/utils/constants';
import { cubicEasingFn } from '~/utils/easings';
import { createScopedLogger, renderLogger } from '~/utils/logger';
import { debounce } from '~/utils/debounce';
import type { ProviderInfo } from '~/types/model';
import { createSampler } from '~/utils/sampler';
import { getTemplates, selectStarterTemplate } from '~/utils/selectStarterTemplate';
import { filesToArtifacts } from '~/utils/fileUtils';
import { supabaseConnection } from '~/lib/stores/supabase';
import { defaultDesignScheme, type DesignScheme } from '~/types/design-scheme';
import type { LlmErrorAlertType } from '~/types/actions';
import { partagerLaCreation } from './creation-partagee';
import { fautIlAdopterLaTranscriptionRestauree } from './late-stored-transcript';
import { projectAiMessagesToChatMessages, type ProjectAiMessagesResponse } from './projectAiTranscript';
import { PendingComposerShell } from './PendingComposerShell';
import { useEditorCompositionHandoff } from './useEditorCompositionHandoff';
import { useChatTerminalRecovery, type PendingChatGeneration } from './useChatTerminalRecovery';
import { useProjectAiTranscriptHydration } from './useProjectAiTranscriptHydration';
import {
  projectModelSelectionFromMetadata,
  projectModelSelectionFromParams,
  projectModelSelectionFromValues,
  providerForModel,
} from './projectModelSelection';

const logger = createScopedLogger('Chat');
const MAX_PROJECT_ARCHIVED_CONVERSATIONS = 24;

/**
 * Deep-clone `value` into a strictly JSON-serializable shape: drop circular
 * references (tracked via a WeakSet), stringify BigInts, and drop functions /
 * undefined / symbols. Used only as a fallback when the /api/chat request body
 * would otherwise make JSON.stringify throw — never on the healthy path.
 */
function sanitizeForJson(value: unknown, seen: WeakSet<object> = new WeakSet()): unknown {
  if (typeof value === 'bigint') {
    return value.toString();
  }

  if (value === null || typeof value !== 'object') {
    // primitives (string/number/boolean) pass through; functions/symbols/undefined drop out via the caller.
    return typeof value === 'function' || typeof value === 'symbol' ? undefined : value;
  }

  if (seen.has(value)) {
    return undefined; // circular reference — the exact thing that makes JSON.stringify throw.
  }

  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => sanitizeForJson(item, seen) ?? null);
  }

  const out: Record<string, unknown> = {};

  for (const [key, item] of Object.entries(value)) {
    const cleaned = sanitizeForJson(item, seen);

    if (cleaned !== undefined) {
      out[key] = cleaned;
    }
  }

  return out;
}

/**
 * Guard the /api/chat request body against a non-serializable payload.
 *
 * The AI SDK dispatches the request as `fetch(api, { body: JSON.stringify(body) })`,
 * so JSON.stringify runs BEFORE fetch. A circular ref / BigInt anywhere in the
 * body (which can slip in after a project is reopened and its files/messages are
 * re-hydrated) makes JSON.stringify throw, fetch is never called (zero network),
 * and the SDK swallows the throw into onError — the "reopened project won't accept
 * edits" send-stall. This returns the body UNCHANGED (byte-identical) when it is
 * already serializable — so the OpenAI-certified request path is untouched — and
 * only when it would throw does it log the offending top-level key(s) and return a
 * sanitized clone so the POST still goes out instead of being silently lost.
 */
function ensureJsonSafeBody<T>(body: T, label: string): T | unknown {
  try {
    JSON.stringify(body);

    return body;
  } catch (err) {
    const culprits: string[] = [];

    if (body && typeof body === 'object') {
      for (const key of Object.keys(body as Record<string, unknown>)) {
        try {
          JSON.stringify((body as Record<string, unknown>)[key]);
        } catch {
          culprits.push(key);
        }
      }
    }

    console.error(
      `[send] ${label} request body is NOT JSON-serializable (offending key(s): ${
        culprits.join(', ') || 'unknown'
      }) — sanitizing so append() can POST instead of silently dropping the message:`,
      err,
    );

    return sanitizeForJson(body);
  }
}

function initialProjectModelSelection() {
  const metadataSelection = projectModelSelectionFromMetadata(chatMetadata.get());

  if (typeof window === 'undefined') {
    return metadataSelection;
  }

  return projectModelSelectionFromParams(new URLSearchParams(window.location.search)) ?? metadataSelection;
}

type ProjectAiConversationResponse = {
  conversation?: {
    id?: string;
  };
};

export function Chat({
  forceWorkbench = false,
  projectIdeMode = false,
  projectId,
  viewerId,
  projectUrl,
  initialIdePanels,
}: {
  forceWorkbench?: boolean;
  projectIdeMode?: boolean;
  projectId?: string;
  viewerId?: string;
  projectUrl?: string;
  initialIdePanels?: Record<string, unknown>;
}) {
  renderLogger.trace('Chat');

  const { ready, initialMessages, storeMessageHistory, importChat, exportChat } = useChatHistory();
  const title = useStore(description);
  const canActivate = useEditorCompositionHandoff(ready);

  useEffect(() => {
    workbenchStore.setReloadedMessages(initialMessages.map((m) => m.id));
  }, [initialMessages]);

  if (!ready || !canActivate) {
    return (
      <PendingComposerShell
        chatStarted={forceWorkbench}
        projectIdeMode={projectIdeMode}
        viewerId={viewerId}
        projectId={projectId}
        projectUrl={projectUrl}
        initialIdePanels={initialIdePanels}
      />
    );
  }

  return (
    <ChatImpl
      key={JSON.stringify([projectId, viewerId])}
      viewerId={viewerId}
      forceWorkbench={forceWorkbench}
      projectIdeMode={projectIdeMode}
      projectId={projectId}
      projectUrl={projectUrl}
      initialIdePanels={initialIdePanels}
      description={title}
      initialMessages={initialMessages}
      exportChat={exportChat}
      storeMessageHistory={storeMessageHistory}
      importChat={importChat}
    />
  );
}

const processSampledMessages = createSampler(
  (options: {
    messages: Message[];
    initialMessages: Message[];
    isLoading: boolean;
    parseMessages: (messages: Message[], isLoading: boolean) => void;
    persistMessageHistory: (messages: Message[]) => Promise<void>;
    isCurrent: () => boolean;
  }) => {
    const { messages, initialMessages, isLoading, parseMessages, persistMessageHistory } = options;

    if (!options.isCurrent()) {
      return;
    }

    workbenchStore.setReloadedMessages(initialMessages.map((message) => message.id));

    const processed = processStreamSnapshot({
      messages,
      initialMessages,
      isLoading,
      isCurrent: options.isCurrent,
      isAborted: () => chatStore.get().aborted,
      parseMessages,
      finishFileActions: (messageId) => workbenchStore.finishStreamingFileActions(messageId),
    });

    if (!processed) {
      return;
    }

    if (messages.length > 0 && messages !== initialMessages) {
      void persistMessageHistory(messages);
    }
  },
  50,
);

interface ChatProps {
  forceWorkbench?: boolean;
  projectIdeMode?: boolean;
  projectId?: string;
  viewerId?: string;
  projectUrl?: string;
  initialIdePanels?: Record<string, unknown>;
  initialMessages: Message[];
  storeMessageHistory: (messages: Message[]) => Promise<void>;
  importChat: (description: string, messages: Message[]) => Promise<void>;
  exportChat: () => void;
  description?: string;
}

export const ChatImpl = memo(
  ({
    forceWorkbench = false,
    projectIdeMode = false,
    projectId,
    viewerId,
    projectUrl,
    initialIdePanels,
    description,
    initialMessages,
    storeMessageHistory,
    importChat,
    exportChat,
  }: ChatProps) => {
    useShortcuts();

    const { i18n } = useTranslation();
    const language = i18n.resolvedLanguage ?? i18n.language;
    const copy = getChatClientCopy(language);
    const astCopy = getClientAstResidualCopy(language);

    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const composerRevision = useRef(0);
    const [draftHost, setDraftHost] = useState<HTMLDivElement | null>(null);
    const [chatStarted, setChatStarted] = useState(initialMessages.length > 0);
    const [uploadedFiles, setUploadedFiles] = useState<File[]>([]);
    const [imageDataList, setImageDataList] = useState<string[]>([]);
    const [searchParams, setSearchParams] = useSearchParams();
    const [fakeLoading, setFakeLoading] = useState(false);
    const preparation = useRef<AbortController | null>(null);

    useEffect(() => () => preparation.current?.abort(), [projectId]);

    const [stopRequested, setStopRequested] = useState(false);
    const [pendingEdit, setPendingEdit] = useState<{ messageId: string; text: string }>();

    useEffect(() => {
      setStopRequested(false);
      setPendingEdit(undefined);
    }, [projectId, viewerId]);

    /*
     * Souscrit, pas lu au vol : `chatMetadata.get()` ne déclenche aucun rendu,
     * si bien que l'hydratation de la transcription n'était jamais relancée
     * quand l'identifiant de conversation arrivait après le premier rendu.
     */
    const metadataAiConversationId = useStore(chatMetadata)?.aiConversationId;

    const files = useStore(workbenchStore.files);
    const filesHydrated = useStore(workbenchStore.filesHydrated);
    const [designScheme, setDesignScheme] = useState<DesignScheme>(defaultDesignScheme);
    const actionAlert = useStore(workbenchStore.alert);
    const deployAlert = useStore(workbenchStore.deployAlert);
    const supabaseConn = useStore(supabaseConnection);

    const selectedProject = supabaseConn.stats?.projects?.find(
      (project) => project.id === supabaseConn.selectedProjectId,
    );

    const supabaseAlert = useStore(workbenchStore.supabaseAlert);
    const { activeProviders, promptId, autoSelectTemplate, contextOptimizationEnabled } = useSettings();
    const [llmErrorAlert, setLlmErrorAlert] = useState<LlmErrorAlertType | undefined>(undefined);
    const initialSelectionRef = useRef(projectIdeMode ? initialProjectModelSelection() : null);

    const [model, setModel] = useState(() => {
      if (initialSelectionRef.current?.model) {
        return initialSelectionRef.current.model;
      }

      const savedModel = Cookies.get('selectedModel');

      return savedModel || DEFAULT_MODEL;
    });
    const [provider, setProvider] = useState(() => {
      if (initialSelectionRef.current?.provider) {
        return initialSelectionRef.current.provider;
      }

      const savedProvider = Cookies.get('selectedProvider');
      const savedModel = Cookies.get('selectedModel') || DEFAULT_MODEL;
      const providerForSavedModel = providerForModel(savedModel);

      return (PROVIDER_LIST.find((p) => p.name === savedProvider) ||
        providerForSavedModel ||
        DEFAULT_PROVIDER) as ProviderInfo;
    });

    const { showChat } = useStore(chatStore);
    const [animationScope, animate] = useAnimate();
    const [apiKeys, setApiKeys] = useState<Record<string, string>>({});
    const [chatMode, setChatMode] = useState<'discuss' | 'build'>('build');

    /*
     * Composer power controls + Plan toggle, mirrored from the values ChatBox /
     * BaseChat persist to localStorage. Held here (not just in ChatBox) so they
     * can be sent in the /api/chat body — previously these toggles were UI-only
     * and never reached the server. Kept in sync via the custom events those
     * components dispatch on change (decoupled, no prop threading through the
     * volatile BaseChat).
     */
    const [agentPower, setAgentPower] = useState<{
      buildTier?: 'lite' | 'power' | 'max';
      highPowerModel?: boolean;
      extendedThinking?: boolean;
      turboMode?: boolean;
    } | null>(null);

    const lastRequestWasExplicitRef = useRef(false);

    const [planFirstEnabled, setPlanFirstEnabled] = useState(false);

    /*
     * Per-request MCP server allow-list (null = all enabled). Synced from the
     * composer's MCP panel via localStorage + a custom event, like agentPower.
     */
    const [enabledMcpServers, setEnabledMcpServers] = useState<string[] | null>(null);

    useEffect(() => {
      if (typeof window === 'undefined') {
        return undefined;
      }

      const readAgentPower = () => {
        try {
          const raw = window.localStorage.getItem('vibecore.agentPower');
          setAgentPower(raw ? JSON.parse(raw) : null);
        } catch {
          // ignore malformed/blocked storage
        }
      };

      const readPlanFirst = () => {
        try {
          setPlanFirstEnabled(window.localStorage.getItem('vibecore:agent-plan-first-default') === 'true');
        } catch {
          // ignore
        }
      };

      const readMcpEnabled = () => {
        try {
          const raw = window.localStorage.getItem('vibecore.mcpEnabledServers');
          const parsed = raw ? JSON.parse(raw) : null;
          setEnabledMcpServers(Array.isArray(parsed) ? parsed.filter((n) => typeof n === 'string') : null);
        } catch {
          // ignore malformed/blocked storage
        }
      };

      readAgentPower();
      readPlanFirst();
      readMcpEnabled();

      const onPower = (event: Event) => {
        const detail = (event as CustomEvent).detail;
        setAgentPower(detail && typeof detail === 'object' ? detail : null);
      };
      const onPlanFirst = (event: Event) => {
        setPlanFirstEnabled(Boolean((event as CustomEvent).detail));
      };
      const onMcpEnabled = (event: Event) => {
        const detail = (event as CustomEvent).detail;
        setEnabledMcpServers(Array.isArray(detail) ? detail.filter((n) => typeof n === 'string') : null);
      };
      const onStorage = (event: StorageEvent) => {
        if (event.key === 'vibecore.agentPower') {
          readAgentPower();
        }

        if (event.key === 'vibecore:agent-plan-first-default') {
          readPlanFirst();
        }

        if (event.key === 'vibecore.mcpEnabledServers') {
          readMcpEnabled();
        }
      };

      window.addEventListener('vibecore:agent-power-change', onPower as EventListener);
      window.addEventListener('vibecore:plan-first-change', onPlanFirst as EventListener);
      window.addEventListener('vibecore:mcp-enabled-servers-change', onMcpEnabled as EventListener);
      window.addEventListener('storage', onStorage);

      return () => {
        window.removeEventListener('vibecore:agent-power-change', onPower as EventListener);
        window.removeEventListener('vibecore:plan-first-change', onPlanFirst as EventListener);
        window.removeEventListener('vibecore:mcp-enabled-servers-change', onMcpEnabled as EventListener);
        window.removeEventListener('storage', onStorage);
      };
    }, []);

    const [selectedElement, setSelectedElement] = useState<ElementInfo | null>(null);
    const mcpSettings = useMCPStore((state) => state.settings);
    const latestMessagesRef = useRef<Message[]>(initialMessages);
    const recoveredAssistantId = useRef<string>();

    /*
     * LE TOUR QUE CE NAVIGATEUR A VU PARTIR ET PAS FINIR (voir
     * `~/lib/chat/tour-en-cours`). Déclaré AVANT que le parseur ne traite le fil
     * — ici, au premier rendu, pour le cache local ; dans `applyTranscript` pour
     * le fil relu du serveur — sinon ses actions sont déjà sautées comme
     * historiques. Ses fichiers arrivent alors EN REVUE.
     */
    const repriseDuTourARmer = useRef(false);

    const reprendreLeDernierTourSiInterrompu = (fil: Message[], conversationId?: string) => {
      if (!projectIdeMode || !projectId || !tourInterrompuAReprendre(projectId)) {
        return;
      }

      const dernier = [...fil].reverse().find((message) => message.role === 'assistant');

      if (dernier) {
        workbenchStore.reprendreLeTourInterrompu(dernier.id, conversationId);
        repriseDuTourARmer.current = true;
      }
    };

    const repriseDuCacheLocal = useRef(false);

    if (!repriseDuCacheLocal.current) {
      repriseDuCacheLocal.current = true;
      reprendreLeDernierTourSiInterrompu(initialMessages);
    }

    /*
     * Composer send-stall guard: `lastStreamActivityRef` records the last time a
     * chat stream delta arrived. A watchdog resets a stuck `isLoading` after a
     * stall, and `sendMessage` uses it to avoid silently swallowing a send when
     * the stream is dead. See app/lib/chat/composer-send-guard.ts.
     */
    const lastStreamActivityRef = useRef<number>(0);
    const stallWatchdogRef = useRef<ReturnType<typeof setInterval> | null>(null);

    /*
     * Rattrapage à la reprise — armé par `onError` et le chien de garde, défini
     * après `useChat` (il a besoin de `setMessages`) : d'où la référence.
     */
    const armerRattrapageRef = useRef<() => void>(() => undefined);

    /*
     * Fast-recovery for a stuck stream: `isLoadingRef` mirrors the latest
     * `isLoading` so a deferred timer reads the CURRENT value (not a stale
     * closure), and `handledCompletionsRef` tracks how many authoritative
     * terminal completions we've already acted on so we only react to a FRESH
     * one (a new completion this turn), never a stale one from a prior turn.
     */
    const isLoadingRef = useRef(false);
    const handledCompletionsRef = useRef(0);
    const pendingPersistRef = useRef<Message[] | null>(null);
    const persistInFlightRef = useRef<Promise<void> | null>(null);
    const rangPersistanceRef = useRef(0);

    /*
     * GÉNÉRATION DU FIL — incrémentée à chaque « Effacer l'historique ».
     *
     * La synchronisation de la transcription attend `ensureProjectAiConversation`.
     * Si le fil est effacé PENDANT cette attente, l'identifiant rendu est celui
     * de la conversation NEUVE — et l'ancien fil s'y écrivait. Mesuré le 06/09
     * (sonde probe-clear.mjs, effacement juste après l'affichage) : quatre
     * messages `PUT` dans la conversation neuve, puis quatre messages à l'écran
     * au rechargement. Un instantané pris sous une génération antérieure ne se
     * synchronise plus.
     */
    const generationDuFilRef = useRef(0);
    const creationDeConversationRef = useRef<Promise<string> | null>(null);
    const filVideParLUtilisateurRef = useRef(false);

    const backendAiConversationIdRef = useRef<string | undefined>(
      projectIdeMode ? chatMetadata.get()?.aiConversationId : undefined,
    );

    /*
     * Tracks an in-flight initial project generation (the queued pendingPrompt) so
     * onFinish/onError can decide whether to clear it. The prompt is the project's
     * only retry handle, so it is cleared ONLY once the agent has actually written a
     * file; a failed/empty/errored attempt keeps it so generation retries on the
     * next open instead of leaving the project stuck with just its seeded README.
     */
    /*
     * LE PROMPT RÉCUPÉRABLE, tel qu'il vit vraiment dans `ProjectIdeState.chat`.
     *
     * Alimente le bouton « Générer l'application ». Sans lui, ce bouton cherchait
     * le prompt dans le README — d'où BUG-QA-PROMPT-IN-README l'a retiré — et ne
     * pouvait donc plus s'afficher pour aucun projet récent.
     */
    const [promptDeSecours, setPromptDeSecours] = useState<string | undefined>(undefined);

    const pendingGenerationRef = useRef<PendingChatGeneration | null>(null);

    const [promptAck, setPromptAck] = useState<PromptAck>();

    const submittedPrompt = useRef<
      NonNullable<LlmErrorAlertType['failedPrompt']> & {
        draftRevision?: number;
        draftScope?: string;
        firstInProject: boolean;
        viewerId?: string;
        conversationId?: string;
        content: string;
      }
    >();
    useLayoutEffect(() => {
      setPromptAck(undefined);

      const stop = chatMetadata.listen((metadata) => {
        const current = submittedPrompt.current;

        if (current?.conversationId && current.conversationId !== metadata?.aiConversationId) {
          submittedPrompt.current = undefined;
          setPromptAck(undefined);
        }
      });

      return () => {
        stop();
        submittedPrompt.current = undefined;
      };
    }, [projectId, viewerId]);

    const retryInFlight = useRef(false);
    const unavailableGeneration = useRef<{ projectId: string; generation: PendingChatGeneration }>();

    const terminalRecovery = useChatTerminalRecovery({
      projectId,
      generation: () => generationDuFilRef.current,
      pendingGeneration: pendingGenerationRef,
      countFiles: () => countWorkspaceFiles(workbenchStore.files.get()),
      consume: (targetProjectId, generation) => {
        void saveProjectIdeMemory(targetProjectId, {
          chat: {
            pendingPrompt: null,
            consumedPrompt: consommerPrompt(generation.pendingPrompt, 'generated'),
          },
        });
      },
    });

    const ensureProjectAiConversation = useCallback(async () => {
      if (!projectIdeMode || !projectId) {
        return undefined;
      }

      const existingConversationId = backendAiConversationIdRef.current ?? chatMetadata.get()?.aiConversationId;

      if (existingConversationId) {
        backendAiConversationIdRef.current = existingConversationId;
        return existingConversationId;
      }

      /*
       * Un seul `POST` à la fois : l'effacement du fil et la boucle de
       * persistance peuvent demander une conversation dans la même seconde
       * (voir `creation-partagee.ts`).
       */
      return partagerLaCreation(creationDeConversationRef, async () => {
        const response = await fetch(`/api/projects/${encodeURIComponent(projectId)}/ai/conversations`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ title: description?.trim() || copy['chatClient.project.agent'] }),
        });

        if (!response.ok) {
          throw new Error(
            formatClientAstResidualCopy(astCopy['clientAst.chat.technical.conversationCreate'], {
              status: response.status,
            }),
          );
        }

        const payload = (await response.json()) as ProjectAiConversationResponse;
        const conversationId = payload.conversation?.id;

        if (!conversationId) {
          throw Object.assign(new Error(), { code: 'CHAT_CONVERSATION_ID_MISSING' });
        }

        const nextMetadata = { ...(chatMetadata.get() ?? {}), aiConversationId: conversationId };
        chatMetadata.set(nextMetadata);
        backendAiConversationIdRef.current = conversationId;

        await saveProjectIdeMemory(projectId, {
          chat: {
            metadata: nextMetadata,
          },
        });

        return conversationId;
      });
    }, [astCopy, copy, description, projectId, projectIdeMode]);

    const syncProjectAiTranscript = useCallback(
      async (nextMessages: Message[], generation = generationDuFilRef.current, terminal = false) => {
        if (!projectIdeMode || !projectId || nextMessages.length === 0) {
          return;
        }

        const transcript = projectAiTranscriptMessages(nextMessages);

        if (transcript.length === 0) {
          return;
        }

        /*
         * Un fil d'une génération passée ne se pousse pas — et ne demande pas
         * non plus de conversation : mesuré le 14/09, la persistance des
         * messages d'AVANT l'effacement créait une conversation neuve à côté de
         * celle que l'effacement venait d'ouvrir.
         */
        if (generation !== generationDuFilRef.current) {
          return;
        }

        const submitted = submittedPrompt.current;

        try {
          const conversationId = await ensureProjectAiConversation();

          if (!conversationId || generation !== generationDuFilRef.current) {
            return;
          }

          if (chatMetadata.get()?.aiConversationId !== conversationId) {
            return;
          }

          if (submitted && submittedPrompt.current === submitted && !submitted.conversationId) {
            submitted.conversationId = conversationId;
          }

          const body = JSON.stringify({ messages: transcript });

          const response = await fetch(
            `/api/projects/${encodeURIComponent(projectId)}/ai/conversations/${encodeURIComponent(
              conversationId,
            )}/transcript`,
            {
              method: 'PUT',
              headers: { 'content-type': 'application/json' },
              body,
              keepalive: terminal && new Blob([body]).size <= 60_000,
            },
          );

          if (!response.ok) {
            throw new Error(
              formatClientAstResidualCopy(astCopy['clientAst.chat.technical.transcriptSync'], {
                status: response.status,
              }),
            );
          }

          if (!submitted || submitted.saved || !viewerId || submittedPrompt.current !== submitted) {
            return;
          }

          const receipt: unknown = await response.json();

          if (
            generation !== generationDuFilRef.current ||
            backendAiConversationIdRef.current !== conversationId ||
            chatMetadata.get()?.aiConversationId !== conversationId
          ) {
            return;
          }

          const accepted = acceptPromptReceipt(submittedPrompt, submitted, transcript, receipt, {
            projectId,
            viewerId,
            conversationId,
          });

          if (accepted) {
            setPromptAck(accepted.ack);
            setLlmErrorAlert((alert) =>
              alert?.failedPrompt === submitted ? { ...alert, failedPrompt: accepted.acknowledged } : alert,
            );
          }
        } catch (error) {
          logStore.logError('Failed to sync project AI transcript', error);
        }
      },
      [astCopy, ensureProjectAiConversation, projectId, projectIdeMode, viewerId],
    );

    /*
     * The sampler serializes full history saves, including the debounced HTTP
     * acknowledgement. At a terminal boundary the previous snapshot can still
     * own that queue. Stage this turn synchronously in the same project cache
     * used by reload and pagehide; merge by message ID, preserving older turns.
     */
    const stageProjectTurn = (finished?: Message) => {
      if (!projectIdeMode || !projectId) {
        return;
      }

      const messages = latestMessagesRef.current;
      const start = messages.findLastIndex((item) => item.role === 'user');

      if (start < 0) {
        return;
      }

      const turn = (finished ? [messages[start], finished] : messages.slice(start)).filter(
        (item) => !item.annotations?.includes('no-store'),
      );

      if (turn.length) {
        void saveProjectIdeMemory(projectId, { chat: { messages: turn.map(publicMessage) } }, undefined, {
          viewerId,
          conversationId: metadataAiConversationId,
        }).catch((error) => {
          logger.warn('Failed to persist project turn', { projectId, error });
        });

        if (finished) {
          // Navigation can end the document before the debounced full-history save resolves.
          void syncProjectAiTranscript(turn, generationDuFilRef.current, true);
        }
      }
    };

    const persistMessageHistory = useCallback(
      (nextMessages: Message[]) => {
        pendingPersistRef.current = nextMessages.map(publicMessage);

        if (persistInFlightRef.current) {
          return persistInFlightRef.current;
        }

        const drainPendingSaves = async () => {
          while (pendingPersistRef.current) {
            const snapshot = pendingPersistRef.current;
            const generation = generationDuFilRef.current;
            pendingPersistRef.current = null;

            /*
             * TROIS HYPOTHÈSES, LE MÊME PROFIL OBSERVABLE.
             *
             * `storeMessageHistory` est ATTENDU et `syncProjectAiTranscript` est
             * en `void` : si le premier ne se résout jamais, la boucle ne repart
             * pas et le verrou de passage unique reste fermé ; si le second est
             * rejeté, personne ne l'apprend. Et si la LONGUEUR transportée
             * plafonne pendant que le flux continue, la perte n'est ni dans l'un
             * ni dans l'autre mais dans l'assemblage.
             *
             * Rien dans les journaux actuels ne sépare ces trois mondes. On
             * journalise donc entrée, sortie et rejet, avec le rang de l'appel et
             * le nombre de caractères : une entrée sans sortie est un blocage, un
             * rejet est un échec silencieux, une longueur qui n'augmente plus est
             * un défaut d'assemblage.
             */

            const rang = (rangPersistanceRef.current += 1);
            const caracteres = caracteresDuFil(snapshot);

            const journal = (cible: CiblePersistance, etape: EtapePersistance, extra?: Record<string, unknown>) =>
              console.info(
                evenementPersistance({ rang, cible, etape, caracteres, messages: snapshot.length, ...extra }),
              );

            const departLocal = Date.now();
            journal('local', 'entree');

            try {
              await storeMessageHistory(snapshot);
              journal('local', 'sortie', { dureeMs: Date.now() - departLocal });
            } catch (erreur) {
              journal('local', 'rejet', { dureeMs: Date.now() - departLocal, erreur: String(erreur).slice(0, 200) });
              throw erreur;
            }

            const departServeur = Date.now();
            journal('serveur', 'entree');

            /*
             * Toujours pas `await` : sérialiser l'écriture durable dans la boucle
             * changerait le comportement qu'on est en train de mesurer. Mais son
             * issue n'est plus muette.
             */
            void syncProjectAiTranscript(snapshot, generation).then(
              () => journal('serveur', 'sortie', { dureeMs: Date.now() - departServeur }),
              (erreur) =>
                journal('serveur', 'rejet', {
                  dureeMs: Date.now() - departServeur,
                  erreur: String(erreur).slice(0, 200),
                }),
            );
          }
        };

        const savePromise = drainPendingSaves()
          .catch((error) => {
            logger.error('Failed to save chat history', error);
            toast.error(copy['chatClient.history.saveFailed']);
          })
          .finally(() => {
            persistInFlightRef.current = null;

            if (pendingPersistRef.current) {
              void persistMessageHistory(pendingPersistRef.current);
            }
          });

        persistInFlightRef.current = savePromise;

        return savePromise;
      },
      [copy, storeMessageHistory, syncProjectAiTranscript],
    );

    /*
     * Single source of truth for the /api/chat request body. Extracted so the
     * serializability guard in experimental_prepareRequestBody (below) can
     * reconstruct the EXACT payload the SDK would otherwise build — no drift on
     * the OpenAI-certified request path.
     */
    const chatRequestBodyBase = {
      apiKeys,
      files,
      promptId,
      contextOptimization: contextOptimizationEnabled,
      chatMode,
      projectId,
      designScheme,
      supabase: {
        isConnected: supabaseConn.isConnected,
        hasSelectedProject: !!selectedProject,
        credentials: {
          supabaseUrl: supabaseConn?.credentials?.supabaseUrl,
          anonKey: supabaseConn?.credentials?.anonKey,
        },
      },
      maxLLMSteps: mcpSettings.maxLLMSteps,

      /*
       * Le fil auquel appartient ce tour. Le serveur s'en sert pour écrire LA
       * DEMANDE en base dès la réception, avant tout appel au modèle — sans
       * quoi un onglet suspendu fait disparaître jusqu'à la question posée
       * (mesuré en production le 2026-09-23). L'identifiant du message est
       * ajouté au moment de l'envoi : il change à chaque tour.
       */
      ...(backendAiConversationIdRef.current ? { conversationId: backendAiConversationIdRef.current } : {}),

      /*
       * Power controls + Plan toggle, now actually sent to the server so they
       * change the generation (parallel-agent count, planner role budget,
       * agentic depth, and forcing a plan pass). See api.chat.ts.
       */
      ...(agentPower ? { agentPower } : {}),
      planFirstEnabled,
      ...(enabledMcpServers ? { enabledMcpServers } : {}),
    };

    const {
      messages,
      isLoading,
      input,
      handleInputChange,
      setInput,
      stop,
      append,
      setMessages,
      reload,
      error,
      data: chatData,
      setData,
      addToolResult,
    } = useChat({
      api: '/api/chat',

      /*
       * IDENTITÉ STABLE DE LA CONVERSATION.
       *
       * Sans `id`, le SDK clé son magasin sur `useId()` — vérifié dans la source
       * installée (`@ai-sdk/react/dist/index.js`) :
       *
       *   const hookId = useId();
       *   const chatId = id != null ? id : hookId;
       *   const chatKey = typeof api === 'string' ? [api, chatId] : chatId;
       *   useSWR([chatKey, 'messages'], …)
       *
       * `useId()` dépend de la POSITION du composant dans l'arbre. Toute
       * recréation de l'instance — une frontière Suspense qui se résout, un
       * enveloppement conditionnel qui apparaît — produit une clé DIFFÉRENTE, et
       * le hook lit alors un magasin VIDE. Un `setMessages` déjà appliqué reste
       * écrit sous l'ancienne clé : il est perdu sans aucune erreur, sans aucun
       * retrait de nœud, et le panneau affiche un fil vide alors que le réseau a
       * bien rendu les messages.
       *
       * C'est le tableau exact mesuré en production : trois `/messages` en 200
       * avec du contenu réel, zéro erreur, l'échafaudage du transcript monté et
       * sa liste à zéro enfant, et la garde `hasMessages` restée fausse après
       * chaque application — donc `setMessages` n'alimentait pas l'état que la
       * liste consulte.
       *
       * Une conversation a une identité propre ; elle ne doit pas dépendre de la
       * forme de l'arbre. En mode projet c'est le projet qui la porte.
       */
      id: projectIdeMode && projectId ? `project:${projectId}` : undefined,
      body: chatRequestBodyBase,

      /*
       * Serializability guard on the request body — see ensureJsonSafeBody. This
       * reconstructs the EXACT body the SDK would otherwise build (id + messages +
       * data + our body base + per-request body) so there is no drift on the
       * OpenAI-certified path, then guards it: identity when already serializable,
       * sanitized-with-a-loud-log only when JSON.stringify would throw. This is the
       * fix for the reopened-project send-stall where append() produced zero POST.
       */
      experimental_prepareRequestBody: ({ id, messages: requestMessages, requestData, requestBody }) => {
        annulerRattrapage();
        recoveredAssistantId.current = undefined;
        terminalRecovery.begin();
        unavailableGeneration.current = undefined;
        setLlmErrorAlert(undefined);

        // The SDK is already submitted; pre-request/template loading must not outlive its transport.
        setFakeLoading(false);

        /*
         * La demande part avec les fichiers tels qu'ils sont : c'est CE que l'agent
         * lit. Un enregistrement de l'utilisateur après cet instant, l'agent ne
         * l'a pas vu — l'acceptation de ses propositions le fusionne au lieu de
         * l'écraser (`AgentPatchProposal.contenuLu`).
         */
        workbenchStore.noterLaLectureDeLAgent();

        if (projectIdeMode && projectId) {
          noterLeTourEnCours(projectId);
        }

        // Read at dispatch, so the displayed per-mode selection cannot lag a React render.
        const tier = agentPower?.buildTier ?? 'power';
        const explicitModelChoice = lireChoix()[tier];
        const explicitRunId = [...requestMessages].reverse().find((message) => message.role === 'user')?.id;

        if (submittedPrompt.current && explicitRunId !== submittedPrompt.current.messageId) {
          submittedPrompt.current = undefined;
        }

        lastRequestWasExplicitRef.current = Boolean(explicitModelChoice);

        return ensureJsonSafeBody(
          {
            id,
            messages: requestMessages.map((message: Message & { firstIdeaProvenance?: FirstIdeaProvenance }) => {
              if (message.firstIdeaProvenance === undefined) {
                return publicMessage(message);
              }

              const { firstIdeaProvenance: _provenance, ...agentMessage } = message;

              return publicMessage(agentMessage);
            }),
            data: requestData,
            ...chatRequestBodyBase,
            ...(requestBody ?? {}),
            explicitModelChoice,
            ...(explicitModelChoice ? { explicitRunId } : {}),

            /*
             * LU AU MOMENT DE L'ENVOI, PAS AU RENDU. Le serveur n'écrit la demande
             * et la réponse en base (#581, #609) que s'il connaît la conversation.
             * `chatRequestBodyBase` la lit au dernier rendu : mesuré en production
             * le 2026-09-30, le premier message d'un projet partait avec
             * `conversationId: null`, et le serveur, allé au bout du tour après une
             * coupure, n'écrivait RIEN — sans le dire.
             */
            ...((backendAiConversationIdRef.current ?? chatMetadata.get()?.aiConversationId)
              ? { conversationId: backendAiConversationIdRef.current ?? chatMetadata.get()?.aiConversationId }
              : {}),
          },
          '/api/chat',
        );
      },

      /*
       * Coalesce token-by-token stream updates into ~40ms frames. Without this
       * the AI SDK calls setMessages on EVERY SSE delta, so the full assistant
       * markdown tree re-parses + re-reconciles per token — the visible
       * stutter/saccade during generation. 40ms (~25fps) keeps streaming smooth
       * to the eye while cutting React work by an order of magnitude on fast
       * streams.
       */
      experimental_throttle: 40,
      sendExtraMessageFields: true,

      /*
       * DIAGNOSTIC — ⚠️ « temporary » DEPUIS DEUX MOIS. Introduit le 2026-07-11
       * (`fix(chat): reopened project append() posted nothing`), et toujours servi :
       * `[chat-fetch]` est présent dans le chunk `Chat.client` de l'image de
       * production, vérifié le 2026-09-10. Il écrit donc dans la console de CHAQUE
       * utilisateur, à CHAQUE requête.
       *
       * Le mot « temporary » ne dit plus rien de vrai : soit on le retire, soit on
       * assume un diagnostic permanent — mais on ne laisse pas un lecteur croire
       * qu'il va disparaître de lui-même. Le retirer est un changement de
       * COMPORTEMENT, hors de cette passe qui ne touche qu'aux commentaires.
       *
       * Ce qu'il fait : wrap the transport fetch so every request the AI
       * SDK actually dispatches to /api/chat is visible in the console. The SDK
       * builds the request as `fetch(api, { body: JSON.stringify(body), ... })`,
       * so JSON.stringify evaluates BEFORE fetch is called: a non-serializable
       * body (circular ref, BigInt, a Blob/File leaked into `files`) throws here,
       * fetch is never invoked (no network entry at all), and the throw is
       * swallowed into onError. If `[send] branch=append` logs but no
       * `[chat-fetch]` line follows, that pre-fetch throw is the cause — surfaced
       * loudly by the onError + serializability probes.
       */
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        console.info(`[chat-fetch] → ${url} method=${init?.method ?? 'GET'} aborted=${init?.signal?.aborted ?? 'n/a'}`);

        const response = await window.fetch(input, init);

        if (response.status === 503 && (pendingGenerationRef.current || submittedPrompt.current?.firstInProject)) {
          // The SDK otherwise retains only the response text. An HTTP refusal is distinct from a lost stream.
          throw Object.assign(new Error(await response.text()), { status: response.status });
        }

        return response;
      }) as typeof fetch,
      onError: (e) => {
        const pending = pendingGenerationRef.current;

        if (!terminalRecovery.fail()) {
          return;
        }

        console.error('[chat-onError] /api/chat request failed (may be a pre-fetch throw swallowed by the SDK):', e);
        setFakeLoading(false);

        /*
         * UNE CONNEXION PERDUE N'EST PAS UN TOUR PERDU. Mesuré le 2026-09-30 :
         * connexion coupée à 42 s, le serveur est allé au bout et a facturé le
         * tour, et le navigateur n'en gardait que le début. Le serveur écrit
         * désormais la réponse complète (#609) ; on va la chercher. Seules les
         * erreurs RÉSEAU arment le rattrapage — une erreur rendue par le serveur
         * dit que le tour a échoué, il n'y a rien à attendre.
         */
        if (estUneCoupureReseau(e)) {
          armerRattrapageRef.current();
        }

        /*
         * A dropped connection / stream error mid-generation never delivers the
         * closing </boltAction>, so any in-flight file actions would otherwise
         * spin forever. Abort them like a manual stop does.
         */
        workbenchStore.abortAllActions();

        const firstProjectTurn = Boolean(projectId && (pending || submittedPrompt.current?.firstInProject));

        const initialFailure =
          firstProjectTurn && estUneCoupureReseau(e)
            ? 'interrupted'
            : projectId && pending && 'status' in e && e.status === 503
              ? 'unavailable'
              : undefined;

        const errorType = handleError(e, 'chat', initialFailure);

        if (projectId && pending && (errorType === 'unavailable' || errorType === 'authentication')) {
          if (errorType === 'unavailable') {
            unavailableGeneration.current = { projectId, generation: pending };
          }

          // Retain the user's idea, but reopening the project must not submit this failed turn again.
          void saveProjectIdeMemory(projectId, {
            chat: { manualRetryPromptId: pending.promptId, manualRetryReason: errorType },
          }).catch((error) => logger.warn('failed to persist queued prompt retry', { projectId, error }));
        }

        pendingGenerationRef.current = null;
        window.setTimeout(() => {
          const snapshot = latestMessagesRef.current;

          if (snapshot.length > 0) {
            void persistMessageHistory(snapshot);
          }
        }, 0);
      },
      onFinish: (message, response) => {
        const outcome = terminalRecovery.finish(message, response.finishReason);

        // A cancelled, unmounted or replaced turn cannot mutate the active conversation.
        if (!outcome) {
          return;
        }

        stageProjectTurn(message);

        const terminal = latestStreamTerminal(message.annotations, message.id);
        logger.info(
          JSON.stringify({
            event: 'chat.stream.terminal',
            finishReason: response.finishReason,
            hasTerminal: Boolean(terminal),
            terminalStatus: terminal?.status ?? 'unknown',
            outcome,
          }),
        );

        const usage = response.usage;
        setData(undefined);

        /*
         * Fail-safe (LOT A): the stream reached its terminal finish, so the UI
         * MUST release regardless of what the post-finish workbench cleanup does.
         * A throw from finalizing a dangling/failed diff action below must never
         * leave `fakeLoading` (or the derived "Stop running" chip) stuck — reset it
         * FIRST, then run the cleanup defensively. The SDK already clears isLoading
         * on a clean finish; this guarantees the local loading flag can't outlive it.
         */
        setFakeLoading(false);

        /*
         * The sampled transcript effect consumes final bytes before queuing file cleanup.
         * Do not abort here: React may not have parsed the final SDK snapshot yet.
         */
        window.setTimeout(() => {
          const snapshot = latestMessagesRef.current;

          if (snapshot.length > 0) {
            void persistMessageHistory(snapshot);
          }
        }, 0);

        /*
         * RP-CKPT-04 — point de restauration automatique, à la Replit : dès
         * que le tour a écrit des fichiers, un commit + un instantané reliés
         * à ce message sont pris en arrière-plan (après la synchronisation du
         * stockage). Le bloc « Checkpoint made … » sous la réponse en vit.
         * Le message reçu ici porte déjà l'annotation `usage` (durée, coût).
         */
        if (projectIdeMode && projectId && message.role === 'assistant' && message.id) {
          const messageComplet = latestMessagesRef.current.find((candidate) => candidate.id === message.id) ?? message;

          if (leTourAEcritDesFichiers(messageComplet)) {
            const conversationId = backendAiConversationIdRef.current ?? chatMetadata.get()?.aiConversationId;
            const fil = latestMessagesRef.current;
            const position = fil.findIndex((candidate) => candidate.id === message.id);

            const turnIndex = (position >= 0 ? fil.slice(0, position) : fil).filter(
              (candidate) => candidate.role === 'assistant',
            ).length;

            void workbenchStore
              .creerLePointDeRestaurationDuTour({
                messageId: message.id,
                conversationId: conversationId ?? undefined,
                turnIndex,
                label: messageDeCommitDuTour(messageComplet.content, ''),
                statistiques: statistiquesDuTour(messageComplet),
              })
              .catch((checkpointError) => {
                logger.warn('Point de restauration de fin de tour non créé', checkpointError);
              });
          }
        }

        if (usage) {
          console.log('Token usage:', usage);
          logStore.logProvider('Chat response stream ended', {
            outcome,
            component: 'Chat',
            action: 'response',
            model,
            provider: provider.name,
            usage,
            messageLength: message.content.length,
          });
        }

        logger.debug('Finished streaming');
      },
      initialMessages,

      // BaseChat restores project drafts from per-tab, conversation-scoped storage.
      initialInput: projectId ? '' : Cookies.get(PROMPT_COOKIE_KEY) || '',
    });

    useLayoutEffect(() => {
      const submitted = submittedPrompt.current;

      if (
        !promptAck ||
        !submitted?.saved ||
        submitted.messageId !== promptAck.messageId ||
        submitted.draftRevision !== composerRevision.current ||
        submitted.conversationId !== metadataAiConversationId ||
        submitted.text !== input
      ) {
        return;
      }

      // Only the accepted submission owns this revision, even when the next edit has identical text.
      if (readComposerDraft(submitted.draftScope) === submitted.text) {
        clearComposerDraft(submitted.draftScope);
      }

      setInput('');
    }, [promptAck, input, metadataAiConversationId, setInput]);

    /*
     * Record a stream heartbeat whenever `messages` change while loading: each
     * throttled delta frame updates `messages`, so this timestamps the last real
     * stream activity. Used by the stall watchdog + the send guard below.
     */
    useEffect(() => {
      if (isLoading) {
        lastStreamActivityRef.current = Date.now();
      }
    }, [messages, isLoading]);

    /*
     * Stall watchdog: while `isLoading`, poll for a dead stream (no delta for
     * STREAM_STALL_MS). A dropped LB/idle connection can leave `isLoading` stuck
     * true with no error/finish; force-stop so the composer is released and the
     * next send is not silently swallowed. Voluntary Stop is unaffected (it goes
     * through abort() directly, not this timer).
     */
    useEffect(() => {
      if (isLoading) {
        lastStreamActivityRef.current = Date.now();

        stallWatchdogRef.current = setInterval(() => {
          if (isStreamStalled(lastStreamActivityRef.current, Date.now())) {
            if (stallWatchdogRef.current) {
              clearInterval(stallWatchdogRef.current);
              stallWatchdogRef.current = null;
            }

            stop();
            setFakeLoading(false);
            workbenchStore.abortAllActions();
            toast.warning(copy['chatClient.generation.stalled']);

            /* Un flux muet est une connexion perdue : le serveur a pu finir sans nous. */
            armerRattrapageRef.current();
          }
        }, 10_000);
      }

      return () => {
        if (stallWatchdogRef.current) {
          clearInterval(stallWatchdogRef.current);
          stallWatchdogRef.current = null;
        }
      };
    }, [copy, isLoading, stop]);

    // Mirror isLoading into a ref so the completion timer below reads the live value.
    useEffect(() => {
      isLoadingRef.current = isLoading;
    }, [isLoading]);

    /*
     * Fast recovery from a dropped terminal close. The server writes an
     * authoritative `progress{label:'response',status:'complete'}` annotation
     * just before it closes a normal-finish stream. If that annotation arrives
     * but the terminal `finish_message`/close is then dropped by the LB, useChat
     * keeps `isLoading` true and the "Stop running" chip hangs for the full 50s
     * stall window — blocking the next send. When we see a FRESH completion (the
     * count rose since the last one handled), give a healthy stream a short grace
     * to close on its own, then force-release if it's still stuck. This never
     * truncates a healthy finish (isLoading flips false within the grace) and,
     * unlike lowering the stall watchdog, cannot false-positive on a slow stream
     * because it only arms after an explicit server completion signal.
     */
    useEffect(() => {
      const completions = countResponseCompletions(chatData);

      if (completions <= handledCompletionsRef.current) {
        return undefined;
      }

      handledCompletionsRef.current = completions;

      if (!isLoading) {
        return undefined;
      }

      const timer = setTimeout(() => {
        if (isLoadingRef.current) {
          stop();
          setFakeLoading(false);
        }
      }, RESPONSE_COMPLETE_GRACE_MS);

      return () => clearTimeout(timer);
    }, [chatData, isLoading, stop]);

    const submittedProjectPromptRef = useRef<string | undefined>(undefined);

    const { enhancingPrompt, promptEnhanced, enhancePrompt, resetEnhancer } = usePromptEnhancer();

    useEffect(() => {
      resetEnhancer();
    }, [projectId, viewerId, resetEnhancer]);

    const [transcriptError, setTranscriptError] = useState<{ retry: () => void } | undefined>(undefined);
    const { parsedMessages, parseMessages } = useMessageParser();

    /*
     * Compact composer in the agent panel (UX refonte, point 3): auto-grows from
     * ~1 line up to ~4-5 lines (140px) then scrolls internally, instead of the big
     * 400px box that ate ~40% of a mobile screen. Standalone/landing composer keeps
     * the roomier sizing.
     */
    const TEXTAREA_MAX_HEIGHT = projectIdeMode ? 140 : chatStarted ? 400 : 200;

    useEffect(() => {
      latestMessagesRef.current = messages;
    }, [messages]);

    const { armer: armerRattrapage, annuler: annulerRattrapage } = useRattrapageALaReprise({
      enabled: Boolean(projectIdeMode && projectId),
      projectId,
      isLoading,
      conversationId: () => backendAiConversationIdRef.current ?? chatMetadata.get()?.aiConversationId,
      messages: () => latestMessagesRef.current,
      appliquer: (fil) => {
        recoveredAssistantId.current = fil.findLast((item) => item.role === 'assistant')?.id;
        latestMessagesRef.current = fil;
        stageProjectTurn();
        setMessages(fil);
        setLlmErrorAlert((alert) => (alert?.errorType === 'interrupted' ? undefined : alert));

        /*
         * A recovered transport receipt does not reconcile pending prompts or applied files.
         * Keep the interrupted marker: clearing it could re-enable automatic prompt replay.
         */
      },
    });

    armerRattrapageRef.current = armerRattrapage;

    /*
     * Le tour repris : si le serveur n'a pas encore écrit sa version finale, le
     * rattrapage va la chercher — et la rejoue, toujours EN REVUE.
     */
    useEffect(() => {
      if (repriseDuTourARmer.current) {
        repriseDuTourARmer.current = false;
        armerRattrapage();
      }
    });

    /*
     * Envoyer, mais seulement une fois la conversation créée : c'est elle qui dit
     * au serveur où écrire la demande et la réponse. Sans cette attente, le
     * PREMIER message d'un projet part sans conversation (mesuré le 2026-09-30).
     * La création est dédoublonnée (`creationDeConversationRef`) et ne coûte
     * qu'une fois ; si elle échoue, on envoie quand même — comme avant.
     */
    const envoyer = useCallback(
      async (...args: Parameters<typeof append>) => {
        await ensureProjectAiConversation().catch((erreur) => {
          logger.warn('conversation non créée avant l’envoi', (erreur as Error)?.message);
        });

        return append(...args);
      },
      [append, ensureProjectAiConversation],
    );

    useEffect(() => {
      Cookies.set('selectedModel', model, { expires: 30 });
      Cookies.set('selectedProvider', provider.name, { expires: 30 });

      if (!projectIdeMode || !projectId) {
        return;
      }

      const currentMetadata = chatMetadata.get() ?? {};

      if (currentMetadata.selectedModel === model && currentMetadata.selectedProvider === provider.name) {
        return;
      }

      const nextMetadata = {
        ...currentMetadata,
        selectedModel: model,
        selectedProvider: provider.name,
      };

      chatMetadata.set(nextMetadata);
      void saveProjectIdeMemory(projectId, {
        chat: {
          metadata: nextMetadata,
        },
      }).catch((error) => {
        logStore.logError('Failed to persist project AI model selection', error);
      });
    }, [model, projectId, projectIdeMode, provider.name]);

    useProjectAiTranscriptHydration({
      enabled: projectIdeMode,
      projectId,
      hasMessages: initialMessages.length > 0 || messages.length > 0,
      conversationId: metadataAiConversationId,
      generationDuFil: () => generationDuFilRef.current,
      resolveConversationId: () => backendAiConversationIdRef.current ?? chatMetadata.get()?.aiConversationId,
      loadTranscript: async (currentProjectId, conversationId) => {
        const response = await fetch(
          `/api/projects/${encodeURIComponent(currentProjectId)}/ai/conversations/${encodeURIComponent(
            conversationId,
          )}/messages`,
        );

        if (!response.ok) {
          throw new Error(
            formatClientAstResidualCopy(astCopy['clientAst.chat.technical.transcriptLoad'], {
              status: response.status,
            }),
          );
        }

        const payload = (await response.json()) as ProjectAiMessagesResponse;

        return projectAiMessagesToChatMessages(payload.messages);
      },
      applyTranscript: async (backendMessages, conversationId) => {
        /*
         * BUG-QA0929-REOUVERTURE-REJOUE — marquer le fil relu À PART : la passe du
         * parseur, que `setMessages` déclenche, remplace les messages rechargés par
         * `initialMessages`, vide sur un appareil neuf, et les écritures
         * historiques de l'agent étaient rejouées par-dessus le travail de
         * l'utilisateur.
         */
        workbenchStore.markHydratedMessages(backendMessages.map((message) => message.id));
        reprendreLeDernierTourSiInterrompu(backendMessages, conversationId);
        setMessages(backendMessages);
        latestMessagesRef.current = backendMessages;
        setChatStarted(true);
        await storeMessageHistory(backendMessages);
      },
      onLoadError: (error) => {
        logStore.logError('Failed to load project AI transcript', error);
      },
      onRetriesExhausted: (retry) => {
        /*
         * Le toast disparaît ; le panneau, lui, reste. Sans état persistant il
         * retombait sur son écran de démarrage et présentait une conversation
         * existante comme neuve.
         */
        setTranscriptError({
          retry: () => {
            setTranscriptError(undefined);
            retry();
          },
        });
        toast.error(copy['chatClient.history.loadFailed'], {
          autoClose: false,
          onClick: retry,
          toastId: 'project-ai-transcript-error',
        });
      },
    });

    useEffect(() => {
      chatStore.setKey('started', initialMessages.length > 0);
    }, []);

    /*
     * Afficher une transcription arrivée APRÈS le montage.
     *
     * ⚠️ Cet effet DOIT dépendre de `initialMessages` et de `messages`. Une
     * première version de ce correctif était posée dans un effet à dépendances
     * vides : elle ne s'exécutait qu'au montage, c'est-à-dire précisément quand
     * la transcription n'est pas encore là. C'est le défaut que ce correctif
     * répare, reproduit dans le correctif lui-même.
     */
    const transcriptionAdoptee = useRef<Message[] | null>(null);

    useEffect(() => {
      if (
        !fautIlAdopterLaTranscriptionRestauree({
          modeProjet: projectIdeMode,
          messagesRestaures: initialMessages.length,
          messagesAffiches: messages.length,
          dejaAdoptee: transcriptionAdoptee.current === initialMessages,
          filVideParLUtilisateur: filVideParLUtilisateurRef.current,
        })
      ) {
        return;
      }

      transcriptionAdoptee.current = initialMessages;
      setMessages(initialMessages);
      latestMessagesRef.current = initialMessages;
      setChatStarted(true);
    }, [initialMessages, messages.length, projectIdeMode, setMessages]);

    useEffect(() => {
      let current = true;

      processSampledMessages({
        messages,
        initialMessages,
        isLoading,
        parseMessages,
        persistMessageHistory,
        isCurrent: () => current,
      });

      return () => {
        current = false;
      };
    }, [initialMessages, isLoading, messages, parseMessages, persistMessageHistory, projectId]);

    const scrollTextArea = () => {
      const textarea = textareaRef.current;

      if (textarea) {
        textarea.scrollTop = textarea.scrollHeight;
      }
    };

    const abort = () => {
      preparation.current?.abort();

      const pending = pendingGenerationRef.current;
      annulerRattrapage();
      terminalRecovery.cancel();
      stageProjectTurn();
      stop();

      /* Un arrêt volontaire n'est pas une coupure : ce que l'utilisateur a arrêté reste arrêté. */
      if (projectId) {
        effacerLeTourEnCours(projectId);

        if (pending) {
          void saveProjectIdeMemory(projectId, {
            chat: { pendingPrompt: null, consumedPrompt: consommerPrompt(pending.pendingPrompt, 'cancelled') },
          }).catch((error) => logger.warn('failed to persist queued prompt cancellation', { projectId, error }));
        }
      }

      /*
       * On the very first message, sendMessage() sets fakeLoading=true and then
       * awaits selectStarterTemplate()/getTemplates() (LLM calls) BEFORE any chat
       * request exists. During that window the composer shows a Stop button, but
       * stop() is a no-op (nothing in flight) and fakeLoading would stay true,
       * leaving the composer permanently stuck on Stop. Clear it here so a Stop
       * during template selection releases the composer; the `aborted` flag below
       * lets the in-flight template chain bail before it reload()s a generation.
       */
      setFakeLoading(false);
      chatStore.setKey('aborted', true);
      workbenchStore.abortAllActions({ manualStop: true });

      const snapshot = latestMessagesRef.current;

      if (snapshot.length > 0) {
        void persistMessageHistory(snapshot);
      }

      logStore.logProvider('Chat response aborted', {
        component: 'Chat',
        action: 'abort',
        model,
        provider: provider.name,
      });
    };

    const lastAutoStreamRetryAtRef = useRef(0);

    const handleError = useCallback(
      (
        error: any,
        context: 'chat' | 'template' | 'llmcall' = 'chat',
        initialFailure?: 'unavailable' | 'interrupted',
      ) => {
        logger.error(`${context} request failed`, error);

        stop();
        setFakeLoading(false);

        let errorInfo = {
          message: error instanceof Error ? error.message : '',
          isRetryable: true,
          statusCode: 500,
          provider: provider.name,
          type: 'unknown' as const,
          retryDelay: 0,
        };

        if (error.message) {
          try {
            const parsed = JSON.parse(error.message);

            if (parsed.error || parsed.message) {
              errorInfo = { ...errorInfo, ...parsed };
            } else {
              errorInfo.message = error.message;
            }
          } catch {
            errorInfo.message = error.message;
          }
        }

        let errorType: LlmErrorAlertType['errorType'] = 'unknown';
        let title = copy['chatClient.error.title.request'];

        const lowerMessage = errorInfo.message.toLowerCase();
        const rawCode = (errorInfo as { code?: unknown }).code;
        const errorCode = typeof rawCode === 'string' ? rawCode : '';

        if (errorCode === 'PROVIDER_CREDITS_EXHAUSTED') {
          errorType = 'provider_credits';
          title = copy['chatClient.error.title.providerCredits'];
          errorInfo.isRetryable = false;
        } else if (errorInfo.statusCode === 401 || lowerMessage.includes('api key')) {
          errorType = 'authentication';
          title = copy['chatClient.error.title.authentication'];
        } else if (errorCode === 'QUOTA_EXCEEDED' || lowerMessage.includes('quota')) {
          /*
           * A plan/org quota exhaustion surfaces as a 429 too, but it is NOT a
           * transient provider rate-limit — waiting will not clear it (it refills
           * next billing period). Classify it as 'quota' BEFORE the generic 429
           * branch so we don't mislabel an exhausted org allowance as an upstream
           * provider rate-limit (e.g. "Rate limit exceeded for OpenAI"), which
           * sends users chasing a non-existent provider outage.
           */
          errorType = 'quota';
          title = copy['chatClient.error.title.quota'];
        } else if (errorInfo.statusCode === 429 || lowerMessage.includes('rate limit')) {
          errorType = 'rate_limit';
          title = copy['chatClient.error.title.rateLimit'];
        } else if (errorInfo.statusCode >= 500) {
          errorType = initialFailure ?? 'network';
          title =
            copy[errorType === 'interrupted' ? 'chatClient.error.title.interrupted' : 'chatClient.error.title.server'];
        }

        logStore.logError(`${context} request failed`, error, {
          component: 'Chat',
          action: 'request',
          error: errorInfo.message,
          context,
          retryable: errorInfo.isRetryable,
          errorType,
          provider: provider.name,
        });

        /*
         * Auto-retry once on a TRANSIENT error (network/5xx/provider rate-limit)
         * before bothering the user — these usually clear on a second attempt, so
         * project creation shouldn't hard-fail on a blip. Time-boxed (one retry per
         * 30s window) so a persistent failure can't loop; quota/auth/token errors
         * are not transient and fall straight through to the alert.
         */
        /*
         * PAS SUR UNE COUPURE RÉSEAU. Une erreur sans code HTTP prend ici
         * `statusCode: 500` par défaut et passait donc pour « transitoire ».
         * Mesuré en production le 2026-09-30 : connexion coupée, `reload()`
         * retirait la réponse affichée et RENVOYAIT la demande pendant que le
         * serveur finissait le premier tour — un second tour facturé si le
         * réseau revient à cet instant. Le rattrapage (`onError`) va chercher
         * la réponse que le serveur est en train d'écrire.
         */
        const coupureReseau = estUneCoupureReseau(error);

        const isTransient =
          (errorType === 'network' || errorType === 'rate_limit') &&
          errorInfo.isRetryable !== false &&
          context === 'chat' &&
          !(error.status === 503 && submittedPrompt.current?.firstInProject) &&
          !lastRequestWasExplicitRef.current &&
          !coupureReseau;

        const now = Date.now();

        if (isTransient && now - lastAutoStreamRetryAtRef.current > 30_000) {
          lastAutoStreamRetryAtRef.current = now;
          logger.warn(`Transient ${errorType} stream error — auto-retrying once`);
          setData([]);
          void reload();

          return errorType;
        }

        // Create API error alert
        setLlmErrorAlert({
          type: 'error',
          title,
          description: errorCode.startsWith('EXPLICIT_RUN_') ? errorInfo.message : '',
          provider: provider.name,
          errorType,
          failedPrompt:
            context === 'chat' && submittedPrompt.current?.projectId === projectId
              ? submittedPrompt.current
              : undefined,
        });
        setData([]);

        return errorType;
      },
      [copy, provider.name, stop, reload, projectId],
    );

    const clearApiErrorAlert = useCallback(() => {
      setLlmErrorAlert(undefined);
    }, []);

    /*
     * One-click Retry from the LLM error alert (LLMApiAlert dispatches this event
     * so it doesn't need a callback threaded through the volatile BaseChat). Clear
     * the alert and re-run the last generation.
     */
    useEffect(() => {
      const onRetry = () => {
        if (isLoading || retryInFlight.current) {
          return;
        }

        const unavailable = unavailableGeneration.current;

        if (unavailable && unavailable.projectId === projectId) {
          pendingGenerationRef.current = unavailable.generation;
          unavailableGeneration.current = undefined;
        }

        setLlmErrorAlert(undefined);
        retryInFlight.current = true;
        void reload().finally(() => {
          retryInFlight.current = false;
        });
      };

      window.addEventListener('vibecore:llm-retry', onRetry);

      return () => window.removeEventListener('vibecore:llm-retry', onRetry);
    }, [isLoading, projectId, reload]);

    /*
     * Retry with a DIFFERENT model from the LLM error alert. reload() re-sends the
     * existing messages as-is, and the server reads the model/provider from the
     * LAST user message's [Model:]/[Provider:] tags — so we must REWRITE those tags
     * to the chosen model before reloading, otherwise the failed model is reused.
     */
    useEffect(() => {
      const onRetryWithModel = (event: Event) => {
        const detail = (event as CustomEvent<{ model?: string; provider?: string }>).detail;
        const nextModel = detail?.model?.trim();
        const nextProvider = detail?.provider?.trim();

        if (!nextModel || !nextProvider) {
          return;
        }

        const current = latestMessagesRef.current;
        const lastUserIndex = [...current].map((message) => message.role).lastIndexOf('user');

        if (lastUserIndex < 0) {
          return;
        }

        const target = current[lastUserIndex];

        const rawContent =
          typeof target.content === 'string'
            ? target.content
            : Array.isArray(target.content)
              ? ((target.content as Array<{ type?: string; text?: string }>).find((part) => part.type === 'text')
                  ?.text ?? '')
              : '';

        /*
         * Only rewrite routing tags in a verified generated prefix. A user
         * may have typed a literal model tag anywhere in their own text.
         */
        const binding = (target as Message & { firstIdeaProvenance?: FirstIdeaProvenance }).firstIdeaProvenance;
        const boundary = matchesFirstIdea(binding, target.id, rawContent) ? binding.offset : 0;
        const prior = rawContent.slice(0, boundary).replace(MODEL_REGEX, '').replace(PROVIDER_REGEX, '');
        const prefix = `[Model: ${nextModel}]\n\n[Provider: ${nextProvider}]\n\n${prior}`;
        const rewritten = prefix + rawContent.slice(boundary);

        const firstIdeaProvenance = {
          messageId: target.id,
          offset: prefix.length,
          contentSha256: firstIdeaDigest(rewritten, prefix.length),
        };
        const updated = current.map((message, index) =>
          index === lastUserIndex ? { ...message, content: rewritten, firstIdeaProvenance } : message,
        );

        setLlmErrorAlert(undefined);
        setModel(nextModel);

        const providerObj = (PROVIDER_LIST.find((entry) => entry.name === nextProvider) ??
          providerForModel(nextModel)) as ProviderInfo;

        if (providerObj) {
          setProvider(providerObj);
          Cookies.set('selectedProvider', providerObj.name, { expires: 30 });
        }

        Cookies.set('selectedModel', nextModel, { expires: 30 });

        setMessages(updated);
        void persistMessageHistory(updated);
        void reload();
      };

      window.addEventListener('vibecore:llm-retry-with-model', onRetryWithModel as EventListener);

      return () => window.removeEventListener('vibecore:llm-retry-with-model', onRetryWithModel as EventListener);
    }, [reload, setMessages, persistMessageHistory, setModel, setProvider]);

    /*
     * Plan-approval gate (step 2): the user approved a proposed plan (Plan mode).
     * Re-run the same turn, this time carrying planApproved + the approved tasks in
     * the request body override, so the server skips re-planning and executes the
     * exact decomposition the user reviewed. reload() regenerates the last turn
     * from the last user message; the body override is merged for this request.
     */
    useEffect(() => {
      const onPlanApproved = (event: Event) => {
        if (isLoading) {
          return;
        }

        const detail = (event as CustomEvent<{ tasks?: Array<{ title: string; roleId: string }> }>).detail;
        const tasks = detail?.tasks;

        if (!tasks?.length) {
          return;
        }

        void reload({ body: { planApproved: true, approvedPlanTasks: tasks } });
      };

      window.addEventListener('vibecore:plan-approved', onPlanApproved as EventListener);

      return () => window.removeEventListener('vibecore:plan-approved', onPlanApproved as EventListener);
    }, [reload, isLoading]);

    const sizeTextarea = useCallback(
      (textarea: HTMLTextAreaElement) => {
        textarea.style.height = 'auto';

        const scrollHeight = textarea.scrollHeight;

        textarea.style.height = `${Math.min(scrollHeight, TEXTAREA_MAX_HEIGHT)}px`;
        textarea.style.overflowY = scrollHeight > TEXTAREA_MAX_HEIGHT ? 'auto' : 'hidden';
      },
      [TEXTAREA_MAX_HEIGHT],
    );

    useEffect(() => {
      if (textareaRef.current) {
        sizeTextarea(textareaRef.current);
      }
    }, [input, sizeTextarea]);

    useEffect(() => {
      const field = textareaRef.current;

      if (!projectIdeMode || !field || typeof ResizeObserver === 'undefined') {
        return undefined;
      }

      /*
       * Rotation changes wrapping without an input event. The keyboard can also
       * lower the CSS height limit while the caret stays on the last line.
       */
      let width = field.clientWidth;
      let frame = 0;

      const observer = new ResizeObserver(() => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => {
          if (field.clientWidth !== width) {
            width = field.clientWidth;
            sizeTextarea(field);
          }

          if (document.activeElement === field && field.selectionStart === field.value.length) {
            field.scrollTop = field.scrollHeight;
          }
        });
      });

      observer.observe(field);

      return () => {
        observer.disconnect();
        cancelAnimationFrame(frame);
      };
    }, [projectIdeMode, sizeTextarea]);

    /*
     * Phase 0 #6 — framer-motion's `animate(selector, …)` throws when the
     * selector matches zero elements (v11+ behaviour). The intro/examples
     * DOM is conditionally rendered, so a navigation that cleaned it up
     * before this runs would blow up the chat boot. Guard each call and
     * swallow framer's empty-target error without failing the boot.
     */
    const animateIfPresent = (
      selector: string,
      keyframes: Parameters<typeof animate>[1],
      options?: Parameters<typeof animate>[2],
    ): Promise<void> => {
      if (typeof document === 'undefined' || !document.querySelector(selector)) {
        return Promise.resolve();
      }

      try {
        return Promise.resolve(animate(selector, keyframes, options)).then(
          () => undefined,
          (error) => {
            logger.warn('chat boot animation skipped', { selector, error });
          },
        );
      } catch (error) {
        logger.warn('chat boot animation threw', { selector, error });

        return Promise.resolve();
      }
    };

    const runAnimation = async () => {
      if (chatStarted) {
        return;
      }

      await Promise.all([
        animateIfPresent('#examples', { opacity: 0, display: 'none' }, { duration: 0.1 }),
        animateIfPresent('#intro', { opacity: 0, flex: 1 }, { duration: 0.2, ease: cubicEasingFn }),
      ]);

      chatStore.setKey('started', true);

      setChatStarted(true);
    };

    useEffect(() => {
      let cancelled = false;

      if (!projectIdeMode || !projectId) {
        return () => {
          cancelled = true;
        };
      }

      getProjectIdeMemory(projectId)
        .then(async (memory) => {
          if (cancelled) {
            return;
          }

          setPromptDeSecours(promptRecuperable(memory.chat));

          const pendingPrompt = memory.chat?.pendingPrompt;
          const prompt = pendingPrompt?.prompt?.trim();

          if (!pendingPrompt || !prompt) {
            return;
          }

          const promptKey = `${projectId}:pending:${pendingPrompt.id}`;

          if (submittedProjectPromptRef.current === promptKey) {
            return;
          }

          /*
           * The pendingPrompt clear is best-effort (a delayed onFinish timer that can
           * be lost if the tab closes right after files were written, or if the save
           * fails). On reopen the file map starts EMPTY and is filled asynchronously,
           * so we must not decide off a not-yet-hydrated snapshot: a 0-file map then
           * looks "ungenerated" and would regenerate over the existing app.
           *
           *   - 'defer'  : files not confirmed hydrated yet — do nothing (no replay,
           *                no clear). The effect re-runs when `filesHydrated` flips.
           *   - 'skip'   : hydration revealed a real app — clear the stale prompt.
           *   - 'replay' : hydration revealed an empty/scaffold project — generate.
           */
          const replayDecision = decidePendingPromptReplay(workbenchStore.files.get(), filesHydrated);

          if (replayDecision === 'defer') {
            return;
          }

          if (replayDecision === 'skip') {
            submittedProjectPromptRef.current = promptKey;

            /*
             * DÉPLACÉ, PAS DÉTRUIT — et journalisé. C'est cette branche qu'on
             * soupçonnait sur le projet d'Avi sans pouvoir le prouver : elle
             * écrivait `null` en silence, indiscernable d'un prompt jamais écrit.
             */
            logger.info('pending prompt consumed without replay (app already present)', {
              projectId,
              promptId: pendingPrompt.id,
            });
            void saveProjectIdeMemory(projectId, {
              chat: {
                pendingPrompt: null,
                consumedPrompt: consommerPrompt(pendingPrompt, 'skipped-existing-app'),
              },
            }).catch((error) => {
              logger.warn('failed to clear stale pending prompt', { projectId, error });
            });

            return;
          }

          if (memory.chat?.manualRetryPromptId === pendingPrompt.id) {
            submittedProjectPromptRef.current = promptKey;

            const lastUserMessage = memory.chat.messages?.findLast((message) => message.role === 'user');

            const unavailable = memory.chat.manualRetryReason === 'unavailable';

            if (lastUserMessage?.content === prompt) {
              if (unavailable) {
                unavailableGeneration.current = {
                  projectId,
                  generation: {
                    promptId: pendingPrompt.id,
                    pendingPrompt,
                    baselineFileCount: countWorkspaceFiles(workbenchStore.files.get()),
                  },
                };
              }

              setLlmErrorAlert({
                type: 'error',
                title: copy[unavailable ? 'chatClient.error.title.server' : 'chatClient.error.title.authentication'],
                description: '',
                provider: pendingPrompt.provider ?? provider.name,
                errorType: unavailable ? 'unavailable' : 'authentication',
              });
            }

            return;
          }

          const firstIdea = memory.chat?.firstProjectIdea;
          const verifiedIdea = matchesFirstIdea(firstIdea, pendingPrompt.id, prompt) ? firstIdea : undefined;

          // Preserve the manual fallback, but never restart a bounded run as Auto on reload.
          if (!(await canAutomaticallyReplayPrompt(projectId)) || cancelled) {
            return;
          }

          submittedProjectPromptRef.current = promptKey;

          const requestedSelection = projectModelSelectionFromValues(pendingPrompt.model, pendingPrompt.provider);
          const selectedModel = requestedSelection?.model ?? model;
          const selectedProvider = requestedSelection?.provider ?? provider;

          if (requestedSelection) {
            setModel(selectedModel);
            setProvider(selectedProvider);
            Cookies.set('selectedModel', selectedModel, { expires: 30 });
            Cookies.set('selectedProvider', selectedProvider.name, { expires: 30 });
          }

          if (pendingPrompt.aiFallback) {
            toast.warn(copy['chatClient.project.aiFallback'], { autoClose: 8000 });
          }

          runAnimation();

          /*
           * Mark the generation in-flight with the current file count as a baseline
           * instead of clearing the prompt now. onFinish clears pendingPrompt once
           * the agent has written at least one file; a failed/empty attempt leaves it
           * in storage so generation retries on the next open (no stranded project).
           */
          pendingGenerationRef.current = {
            promptId: pendingPrompt.id,

            /*
             * On garde le prompt LUI-MÊME, pas seulement son identifiant : au
             * moment de la consommation (1,5 s plus tard) la mémoire a pu être
             * rechargée, et relire `pendingPrompt` depuis le serveur ferait
             * perdre exactement ce qu'on cherche à conserver.
             */
            pendingPrompt,
            baselineFileCount: countWorkspaceFiles(workbenchStore.files.get()),
          };

          void envoyer({
            role: 'user',
            content: prompt,
            ...(verifiedIdea ? { id: pendingPrompt.id, firstIdeaProvenance: verifiedIdea } : {}),
          });
        })
        .catch((error) => {
          logger.warn('failed to load queued project prompt', { projectId, error });
        });

      return () => {
        cancelled = true;
      };
    }, [envoyer, copy, model, projectId, projectIdeMode, provider, runAnimation, filesHydrated]);

    useEffect(() => {
      const prompt = searchParams.get('prompt')?.trim();
      const requestedSelection = projectModelSelectionFromParams(searchParams);

      if (!projectIdeMode || !projectId || !prompt) {
        return;
      }

      const promptKey = `${projectId}:${prompt}`;

      if (submittedProjectPromptRef.current === promptKey) {
        return;
      }

      /*
       * Same hydration gate as the sibling pendingPrompt effect (above): on reopen
       * the file map starts EMPTY and fills asynchronously, so deciding off a
       * not-yet-hydrated snapshot regenerates over an app that already exists the
       * instant its files load (clobbering files + double-charging tokens).
       *
       *   - 'defer'  : files not confirmed hydrated yet — do nothing (no generate,
       *                no clear); the effect re-runs when `filesHydrated` flips.
       *   - 'skip'   : hydration revealed a real app — clear the ?prompt= param so
       *                it doesn't linger, WITHOUT regenerating.
       *   - 'replay' : hydration revealed an empty/scaffold project — generate once.
       */
      const replayDecision = decidePendingPromptReplay(workbenchStore.files.get(), filesHydrated);

      if (replayDecision === 'defer') {
        return;
      }

      const clearPromptParams = () => {
        const nextParams = new URLSearchParams(searchParams);
        nextParams.delete('prompt');
        nextParams.delete('model');
        nextParams.delete('provider');
        setSearchParams(nextParams, { replace: true });
      };

      if (replayDecision === 'skip') {
        submittedProjectPromptRef.current = promptKey;
        clearPromptParams();

        return;
      }

      submittedProjectPromptRef.current = promptKey;

      const selectedModel = requestedSelection?.model ?? model;
      const selectedProvider = requestedSelection?.provider ?? provider;

      if (requestedSelection) {
        setModel(selectedModel);
        setProvider(selectedProvider);
        Cookies.set('selectedModel', selectedModel, { expires: 30 });
        Cookies.set('selectedProvider', selectedProvider.name, { expires: 30 });
      }

      runAnimation();
      void envoyer({
        role: 'user',
        content: prompt,
      });

      clearPromptParams();
    }, [
      envoyer,
      model,
      projectId,
      projectIdeMode,
      provider.name,
      runAnimation,
      searchParams,
      setSearchParams,
      filesHydrated,
    ]);

    useEffect(() => {
      const requestedSelection = projectModelSelectionFromParams(searchParams);

      if (!projectIdeMode || !requestedSelection || searchParams.has('prompt')) {
        return;
      }

      setModel(requestedSelection.model);
      setProvider(requestedSelection.provider);
      Cookies.set('selectedModel', requestedSelection.model, { expires: 30 });
      Cookies.set('selectedProvider', requestedSelection.provider.name, { expires: 30 });

      const nextParams = new URLSearchParams(searchParams);
      nextParams.delete('model');
      nextParams.delete('provider');
      setSearchParams(nextParams, { replace: true });
    }, [projectIdeMode, searchParams, setSearchParams]);

    useEffect(() => {
      if (!projectIdeMode || !searchParams.has('promptQueueError')) {
        return;
      }

      toast.error(copy['chatClient.project.promptQueueFailed'], { autoClose: 8000 });

      const nextParams = new URLSearchParams(searchParams);
      nextParams.delete('promptQueueError');
      setSearchParams(nextParams, { replace: true });
    }, [copy, projectIdeMode, searchParams, setSearchParams]);

    useEffect(() => {
      if (!projectIdeMode || searchParams.get('aiFallback') !== 'true') {
        return;
      }

      toast.warn(copy['chatClient.project.aiFallback'], { autoClose: 8000 });

      const nextParams = new URLSearchParams(searchParams);
      nextParams.delete('aiFallback');
      nextParams.delete('aiFallbackReason');
      setSearchParams(nextParams, { replace: true });
    }, [copy, projectIdeMode, searchParams, setSearchParams]);

    // Helper function to create message parts array from text and images
    const createMessageParts = (text: string, images: string[] = []): Array<TextUIPart | FileUIPart> => {
      // Create an array of properly typed message parts
      const parts: Array<TextUIPart | FileUIPart> = [
        {
          type: 'text',
          text,
        },
      ];

      // Add image parts if any
      images.forEach((imageData) => {
        // Extract correct MIME type from the data URL
        const mimeType = imageData.split(';')[0].split(':')[1] || 'image/jpeg';

        // Create file part according to AI SDK format
        parts.push({
          type: 'file',
          mimeType,
          data: imageData.replace(/^data:image\/[^;]+;base64,/, ''),
        });
      });

      return parts;
    };

    // Helper function to convert File[] to Attachment[] for AI SDK
    const filesToAttachments = (files: File[]): Promise<Attachment[] | undefined> => {
      const reads = files.map((file) => {
        const reader = new FileReader();

        const result = new Promise<Attachment | undefined>((resolve) => {
          reader.onloadend = () => resolve({ name: file.name, contentType: file.type, url: reader.result as string });

          reader.onerror = () => {
            toast.error(formatChatClientCopy(copy['chatClient.attachment.readFailed'], { name: file.name }));
            resolve(undefined);
          };
        });

        // A synchronous failure to start reading must leave the unsent attachment in the composer.
        reader.readAsDataURL(file);

        return result;
      });

      return Promise.all(reads).then((attachments) => {
        const readable = attachments.filter((attachment): attachment is Attachment => attachment !== undefined);

        return readable.length > 0 ? readable : undefined;
      });
    };

    const sendMessage = async (_event: React.UIEvent, messageInput?: string, userText?: string) => {
      const messageContent = messageInput || input;

      if (!messageContent?.trim()) {
        return;
      }

      /*
       * Never silently swallow a send. If a stream is genuinely ACTIVE, stop it
       * and tell the user to resend (recoverable, not a muted loss). If `isLoading`
       * is stuck on a STALLED stream (dropped LB/idle, no delta for the stall
       * window), reset and fall through to actually send the new message.
       */
      const sendDecision = classifySend(isLoading, lastStreamActivityRef.current, Date.now());

      if (sendDecision === 'stop-active') {
        abort();
        toast.info(copy['chatClient.generation.stopped']);

        return;
      }

      /*
       * BUG-QA0928-RUNTIME-ID-PROJET — le démarrage a été refusé pour quota :
       * l'agent travaillerait (et consommerait du crédit) pour ne rien pouvoir
       * écrire. On le dit AVANT, et on garde la saisie intacte.
       */
      if (projectIdeMode && demarrageRefusePourQuotaStore.get()) {
        toast.warning(getEcrituresEnAttenteCopy(language)['ecrituresEnAttente.quotaAvantEnvoi'], {
          toastId: 'quota-avant-envoi',
          autoClose: 12000,
        });

        return;
      }

      setStopRequested(false);
      setPendingEdit(undefined);

      resetEnhancer();

      if (sendDecision === 'reset-and-send') {
        stop();
        setFakeLoading(false);
        chatStore.setKey('aborted', false);

        // fall through — post the new message instead of losing it to a stuck flag.
      }

      /*
       * A later turn can clear the shared aborted flag. Never let a stale
       * selection, download or file read launch a request for that turn.
       */
      preparation.current?.abort();

      const operation = new AbortController();
      preparation.current = operation;

      const { signal } = operation;

      let finalMessageContent = messageContent;

      if (selectedElement) {
        console.log('Selected Element:', selectedElement);

        const elementInfo = `<div class=\"__boltSelectedElement__\" data-element='${JSON.stringify(selectedElement)}'>${JSON.stringify(`${selectedElement.displayText}`)}</div>`;
        finalMessageContent = messageContent + elementInfo;
      }

      runAnimation();

      /*
       * A reopened project hydrates its transcript ASYNCHRONOUSLY (backend fetch
       * → setMessages + setChatStarted, see the hydrateBackendTranscript effect).
       * If the user sends during/just-after hydration while the `chatStarted`
       * flag is transiently still false, the old `!chatStarted` guard routed the
       * send into the homepage starter-template / new-chat branch — which
       * OVERWRITES the live transcript with synthetic messages and finishes via
       * reload() instead of append(). Post-reload that path produced ZERO
       * `POST /api/chat` (deterministic repro), silently losing the edit: the
       * "reopened project won't accept edits" bug. Key the branch off LIVE state
       * (any hydrated message, or any project-IDE session) so a reopened
       * conversation always append()s to `/api/chat`.
       */
      const conversationStarted = chatStarted || messages.length > 0 || projectIdeMode;

      // Fail-loud: one line per submit so the exact branch + state is visible in the console.
      console.info(
        `[send] projectIdeMode=${projectIdeMode} chatStarted=${chatStarted} conversationStarted=${conversationStarted} ` +
          `messages=${messages.length} initial=${initialMessages.length} isLoading=${isLoading} decision=${sendDecision}`,
      );

      if (!conversationStarted) {
        console.info('[send] branch=starter-template/new-chat (reload, no append)');
        setFakeLoading(true);

        chatStore.setKey('aborted', false);

        if (autoSelectTemplate) {
          const selection = await selectStarterTemplate({
            message: finalMessageContent,
            model,
            provider,
            signal,
            explicitModelSelected: Boolean(lireChoix()[agentPower?.buildTier ?? 'power']),
          }).catch(() => {
            if (!signal.aborted) {
              toast.warning(copy['chatClient.starter.importFailed']);
            }

            return { template: 'blank', title: '' };
          });

          if (signal.aborted || chatStore.get().aborted) {
            return;
          }

          const { template, title } = selection;

          if (template !== 'blank') {
            const temResp = await getTemplates(template, title, signal).catch((e) => {
              if (signal.aborted) {
                return null;
              }

              if (e.message.includes('rate limit')) {
                toast.warning(copy['chatClient.starter.rateLimited']);
              } else {
                toast.warning(copy['chatClient.starter.importFailed']);
              }

              return null;
            });

            if (temResp) {
              const reloadOptions =
                uploadedFiles.length > 0
                  ? { experimental_attachments: await filesToAttachments(uploadedFiles) }
                  : undefined;

              if (signal.aborted || chatStore.get().aborted) {
                return;
              }

              const { assistantMessage, userMessage } = temResp;
              const userMessageText = finalMessageContent;

              setMessages([
                {
                  id: `1-${new Date().getTime()}`,
                  role: 'user',
                  content: userMessageText,
                  parts: createMessageParts(userMessageText, imageDataList),
                },
                {
                  id: `2-${new Date().getTime()}`,
                  role: 'assistant',
                  content: assistantMessage,
                },
                {
                  id: `3-${new Date().getTime()}`,
                  role: 'user',
                  content: userMessage,
                  annotations: ['hidden'],
                },
              ]);

              reload(reloadOptions);
              setInput('');
              Cookies.remove(PROMPT_COOKIE_KEY);

              setUploadedFiles([]);
              setImageDataList([]);

              resetEnhancer();

              textareaRef.current?.blur();
              setFakeLoading(false);

              return;
            }
          }
        }

        if (signal.aborted) {
          return;
        }

        // If autoSelectTemplate is disabled or template selection failed, proceed with normal message
        const userMessageText = finalMessageContent;
        const attachments = uploadedFiles.length > 0 ? await filesToAttachments(uploadedFiles) : undefined;

        /*
         * Stop pressed during the (possibly slow) template selection / attachment
         * read above must cancel the generation rather than fire it after the fact.
         */
        if (signal.aborted || chatStore.get().aborted) {
          return;
        }

        setMessages([
          {
            id: `${new Date().getTime()}`,
            role: 'user',
            content: userMessageText,
            parts: createMessageParts(userMessageText, imageDataList),
            experimental_attachments: attachments,
          },
        ]);
        reload(attachments ? { experimental_attachments: attachments } : undefined);
        setFakeLoading(false);
        setInput('');
        Cookies.remove(PROMPT_COOKIE_KEY);

        setUploadedFiles([]);
        setImageDataList([]);

        resetEnhancer();

        textareaRef.current?.blur();

        return;
      }

      // The SDK retains the transport error after transcript recovery. Keep the repaired reply on the next send.
      if (error != null && messages.at(-1)?.id !== recoveredAssistantId.current) {
        setMessages(messages.slice(0, -1));
      }

      const messageId = generateId();
      setPromptAck(undefined);

      const sentRevision = ++composerRevision.current;
      const modifiedFiles = workbenchStore.getModifiedFiles();

      const messageText =
        modifiedFiles === undefined
          ? finalMessageContent
          : filesToArtifacts(modifiedFiles, `${Date.now()}`, language) + finalMessageContent;

      submittedPrompt.current = projectId
        ? {
            projectId,
            viewerId,
            conversationId: chatMetadata.get()?.aiConversationId,
            content: messageText,
            draftRevision: userText === input ? sentRevision : undefined,
            draftScope: composerDraftScope(projectId, viewerId, metadataAiConversationId ?? null),
            text: userText ?? messageContent,
            messageId,
            firstInProject: !messages.some((message) => message.role === 'user'),
          }
        : undefined;

      /*
       * Only the composer knows where its generated instructions end.
       * Bind that boundary to the exact stored bytes and message identity.
       */
      const offset =
        userText !== undefined && messageContent.endsWith(userText)
          ? messageText.length - finalMessageContent.length + messageContent.length - userText.length
          : 0;
      const provenance =
        offset > 0
          ? { firstIdeaProvenance: { messageId, offset, contentSha256: firstIdeaDigest(messageText, offset) } }
          : {};

      const parts = createMessageParts(messageText, imageDataList);
      const pendingAttachments = uploadedFiles.length > 0 ? filesToAttachments(uploadedFiles) : undefined;

      // All file reads have started. Reserve this selection before the next draft can add files.
      setUploadedFiles([]);
      setImageDataList([]);
      resetEnhancer();

      chatStore.setKey('aborted', false);

      const attachmentOptions = pendingAttachments ? { experimental_attachments: await pendingAttachments } : undefined;

      if (signal.aborted) {
        return;
      }

      if (modifiedFiles !== undefined) {
        console.info(
          `[send] branch=append (with modified-files artifact) → POST /api/chat, messages=${messages.length}`,
        );
        await envoyer(
          {
            id: messageId,
            role: 'user',
            content: messageText,
            ...provenance,
            parts,
          },
          attachmentOptions,
        );

        if (!signal.aborted) {
          workbenchStore.resetAllFileModifications();
        }
      } else {
        console.info(`[send] branch=append (plain) → POST /api/chat, messages=${messages.length}`);
        await envoyer(
          {
            id: messageId,
            role: 'user',
            content: messageText,
            ...provenance,
            parts,
          },
          attachmentOptions,
        );
      }

      // append settles at the end of the stream. The user may already be drafting another message.
      if (!projectIdeMode && !signal.aborted && composerRevision.current === sentRevision) {
        setInput('');

        if (!projectId) {
          Cookies.remove(PROMPT_COOKIE_KEY);
        }

        textareaRef.current?.blur();
      }
    };

    /**
     * Handles the change event for the textarea and updates the input state.
     * @param event - The change event from the textarea.
     */
    const onTextareaChange = (event: React.ChangeEvent<HTMLTextAreaElement>) => {
      composerRevision.current += 1;
      resetEnhancer();
      handleInputChange(event);
    };

    /**
     * Debounced function to cache the prompt in cookies.
     * Caches the trimmed value of the textarea input after a delay to optimize performance.
     */
    const debouncedCachePrompt = useCallback(
      debounce((event: React.ChangeEvent<HTMLTextAreaElement>) => {
        const trimmedValue = event.target.value.trim();
        Cookies.set(PROMPT_COOKIE_KEY, trimmedValue, { expires: 30 });
      }, 1000),
      [],
    );

    useEffect(() => {
      const storedApiKeys = Cookies.get('apiKeys');

      if (storedApiKeys) {
        try {
          setApiKeys(JSON.parse(storedApiKeys));
        } catch {
          // A corrupted cookie must not crash the chat on mount.
          setApiKeys({});
        }
      }
    }, []);

    const handleModelChange = (newModel: string) => {
      setModel(newModel);
      Cookies.set('selectedModel', newModel, { expires: 30 });
    };

    const handleProviderChange = (newProvider: ProviderInfo) => {
      setProvider(newProvider);
      Cookies.set('selectedProvider', newProvider.name, { expires: 30 });
    };

    const handleWebSearchResult = useCallback(
      (result: string) => {
        const currentInput = input || '';
        const newInput = currentInput.length > 0 ? `${result}\n\n${currentInput}` : result;

        // Update the input via the same mechanism as handleInputChange
        const syntheticEvent = {
          target: { value: newInput },
        } as React.ChangeEvent<HTMLTextAreaElement>;
        handleInputChange(syntheticEvent);
      },
      [input, handleInputChange],
    );

    /*
     * IDE-mode "Regenerate from this prompt". The standalone chat rewinds via a
     * ?rewindTo= URL param consumed by useChatHistory (IndexedDB), which does
     * nothing in the project IDE where the conversation lives in the useChat
     * state and is persisted to project memory. Here we drop the targeted
     * assistant message and everything after it, then reload() to regenerate a
     * fresh response from the preceding user prompt. onFinish persists the
     * regenerated history; we persist the truncation eagerly so a failed/empty
     * regeneration still reflects the rewind.
     */
    const handleRewindToMessage = useCallback(
      (messageId: string) => {
        if (isLoading) {
          return;
        }

        const truncated = computeRewindTruncation(messages, messageId);

        if (!truncated) {
          return;
        }

        setMessages(truncated);
        void persistMessageHistory(truncated);
        void reload();
      },
      [isLoading, messages, setMessages, persistMessageHistory, reload],
    );

    // Editing is a draft operation. Only an explicit send adds a new turn.
    const focusComposer = useCallback(() => {
      requestAnimationFrame(() => {
        const textarea = textareaRef.current;

        if (textarea) {
          textarea.focus();
          textarea.setSelectionRange(textarea.value.length, textarea.value.length);
        }
      });
    }, []);

    const draftFromHistory = useCallback(
      (text: string) => {
        composerRevision.current += 1;
        resetEnhancer();
        setInput(text);
        focusComposer();
      },
      [setInput, focusComposer, resetEnhancer],
    );

    useEffect(() => {
      const onEdit = (event: Event) => {
        if (isLoading || fakeLoading) {
          return;
        }

        const detail = (event as CustomEvent<{ messageId?: string; text?: string }>).detail;
        const messageId = detail?.messageId;
        const text = detail?.text;

        if (!messageId || !text || !latestMessagesRef.current.some((m) => m.role === 'user' && m.id === messageId)) {
          return;
        }

        if (input && input !== text) {
          setPendingEdit({ messageId, text });

          return;
        }

        draftFromHistory(text);
      };

      window.addEventListener('vibecore:edit-message', onEdit);

      return () => window.removeEventListener('vibecore:edit-message', onEdit);
    }, [isLoading, fakeLoading, input, draftFromHistory]);

    /*
     * Select the actual thread before saving a history checkpoint. The IDE rejects
     * writes to another conversation while the previous conversation is active.
     */
    const selectHistoryThread = async (conversationId: string, thread: Message[]) => {
      const revision = composerRevision.current;
      const generation = generationDuFilRef.current;
      const field = textareaRef.current;

      /*
       * A just-restored thread may still own its debounced save. Let that write
       * settle before moving, and abandon stale clicks after edits or unmount.
       */
      await persistInFlightRef.current;

      if (
        !field?.isConnected ||
        revision !== composerRevision.current ||
        generation !== generationDuFilRef.current ||
        isLoadingRef.current
      ) {
        return undefined;
      }

      if (
        !projectId ||
        !viewerId ||
        !conversationId ||
        !thread.length ||
        isLoading ||
        fakeLoading ||
        persistInFlightRef.current ||
        creationDeConversationRef.current ||
        metadataAiConversationId !== chatMetadata.get()?.aiConversationId
      ) {
        return undefined;
      }

      annulerRattrapage();
      terminalRecovery.cancel();
      generationDuFilRef.current += 1;
      backendAiConversationIdRef.current = conversationId;
      workbenchStore.markHydratedMessages(thread.map((message) => message.id));
      latestMessagesRef.current = thread;

      flushSync(() => {
        chatMetadata.set({ ...chatMetadata.get(), aiConversationId: conversationId });
        setPendingEdit(undefined);
      });

      /*
       * The SDK samples setMessages immediately. Stage the IDE checkpoint first
       * so that a new sample reads the destination's metadata, not the old key.
       */
      return () => setMessages(thread);
    };

    const chatView = (
      <BaseChat
        selectHistoryThread={selectHistoryThread}
        creatingConversation={submittedPrompt.current?.draftScope === composerDraftScope(projectId, viewerId, null)}
        draftConversationId={metadataAiConversationId ?? null}
        draftHostRef={setDraftHost}
        ref={animationScope}
        textareaRef={textareaRef}
        input={input}
        showChat={showChat}
        chatStarted={forceWorkbench || chatStarted}
        projectIdeMode={projectIdeMode}
        promptDeSecours={promptDeSecours}
        viewerId={viewerId}
        projectId={projectId}
        projectUrl={projectUrl}
        initialIdePanels={initialIdePanels}
        stopNotice={stopRequested && !isLoading && !fakeLoading ? copy['chatClient.generation.userStopped'] : undefined}
        preparingFirstRequest={fakeLoading && !isLoading}
        isStreaming={isLoading || fakeLoading}
        onStreamingChange={(streaming) => {
          streamingState.set(streaming);
        }}
        enhancingPrompt={enhancingPrompt}
        promptEnhanced={promptEnhanced}
        sendMessage={sendMessage}
        model={model}
        setModel={handleModelChange}
        provider={provider}
        setProvider={handleProviderChange}
        providerList={activeProviders}
        handleInputChange={(e) => {
          onTextareaChange(e);

          if (!projectId) {
            debouncedCachePrompt(e);
          }
        }}
        handleStop={() => {
          abort();
          setStopRequested(true);
        }}
        description={description}
        importChat={importChat}
        exportChat={exportChat}
        transcriptError={transcriptError}
        messages={messages.map((message) => {
          if (message.role === 'user') {
            return message;
          }

          return {
            ...publicMessage(message),
            content: parsedMessages[message.id] ?? message.content,
            contentIsParsed: parsedMessages[message.id] !== undefined,
            originalSource: corpsDuMessage(message.content, message.parts),
          };
        })}
        enhancePrompt={() => {
          enhancePrompt(
            input,
            (input) => {
              composerRevision.current += 1;
              setInput(input);
              scrollTextArea();
            },
            model,
            provider,
            apiKeys,
          );
        }}
        uploadedFiles={uploadedFiles}
        setUploadedFiles={setUploadedFiles}
        imageDataList={imageDataList}
        setImageDataList={setImageDataList}
        actionAlert={actionAlert}
        clearAlert={() => workbenchStore.clearAlert()}
        supabaseAlert={supabaseAlert}
        clearSupabaseAlert={() => workbenchStore.clearSupabaseAlert()}
        deployAlert={deployAlert}
        clearDeployAlert={() => workbenchStore.clearDeployAlert()}
        llmErrorAlert={
          llmErrorAlert?.failedPrompt && llmErrorAlert.failedPrompt.projectId !== projectId ? undefined : llmErrorAlert
        }
        clearLlmErrorAlert={clearApiErrorAlert}
        data={chatData}
        chatMode={chatMode}
        setChatMode={setChatMode}
        append={append}
        onRewindToMessage={handleRewindToMessage}
        resetChat={() => {
          if (projectIdeMode && projectId) {
            getProjectIdeMemory(projectId)
              .then((memory) => {
                const currentMessages = messages.filter((message) => !message.annotations?.includes('no-store'));

                if (!currentMessages.length) {
                  return;
                }

                const now = new Date().toISOString();
                const firstUserMessage = currentMessages.find((message) => message.role === 'user');

                const conversationId =
                  typeof crypto !== 'undefined' && 'randomUUID' in crypto
                    ? crypto.randomUUID()
                    : `${Date.now()}-${Math.random().toString(16).slice(2)}`;

                void saveProjectIdeMemory(projectId, {
                  chat: {
                    id: `project:${projectId}`,
                    description: description ?? copy['chatClient.project.agent'],
                    messages: [],
                    clearMessages: true,
                    conversations: [
                      ...(memory.chat?.conversations ?? []),
                      {
                        id: conversationId,
                        title: String(firstUserMessage?.content ?? copy['chatClient.project.conversation']).slice(
                          0,
                          96,
                        ),
                        messages: currentMessages.map(publicMessage),
                        createdAt: now,
                        updatedAt: now,
                      },
                    ].slice(-MAX_PROJECT_ARCHIVED_CONVERSATIONS),
                  },
                });
              })
              .catch((error) => console.error('Failed to archive project conversation', error));
          }

          /*
           * La transcription restaurée ne doit pas revenir : l'effet d'adoption
           * la réinjectait dans le fil vidé (voir `fautIlAdopterLaTranscriptionRestauree`).
           */
          transcriptionAdoptee.current = initialMessages;
          filVideParLUtilisateurRef.current = true;
          annulerRattrapage();
          terminalRecovery.cancel();
          generationDuFilRef.current += 1;
          submittedPrompt.current = undefined;
          setPromptAck(undefined);
          setMessages([]);
          latestMessagesRef.current = [];
          backendAiConversationIdRef.current = undefined;

          if (projectIdeMode && projectId) {
            const currentMetadata = chatMetadata.get();

            if (currentMetadata?.aiConversationId) {
              const nextMetadata = { ...currentMetadata };
              delete nextMetadata.aiConversationId;
              chatMetadata.set(nextMetadata);
              void saveProjectIdeMemory(projectId, {
                chat: {
                  metadata: nextMetadata,
                },
              });
            }

            /*
             * OUVRIR UNE CONVERSATION NEUVE, tout de suite.
             *
             * Créée à la demande au premier envoi, la conversation « suivante »
             * n'existe pas encore au rechargement : le repli serveur
             * (`completerFilSiVide`, `?limit=1`) retrouve alors la DERNIÈRE
             * conversation — celle qu'on vient d'effacer — et le fil revient.
             * Avi, 06/09 : « quand j'efface l'historique ça ouvre pas une
             * nouvelle conversation ». La créer ici fait d'elle la plus
             * récente ; l'ancienne reste dans l'historique des branches.
             */
            pendingPersistRef.current = null;

            /*
             * Le fil vide est écrit APRÈS la conversation neuve : il porte
             * l'identifiant courant, et c'est celui-là qui doit être le neuf
             * — dans la mémoire de projet comme dans IndexedDB.
             */
            ensureProjectAiConversation()
              .catch((error) => {
                logStore.logError('Failed to open a fresh project AI conversation', error);
              })
              .then(() => persistMessageHistory([]))
              .catch((error) => {
                logger.error('Failed to reset chat history', error);
                toast.error(copy['chatClient.history.resetFailed']);
              });
          } else {
            pendingPersistRef.current = null;
            persistMessageHistory([]).catch((error) => {
              logger.error('Failed to reset chat history', error);
              toast.error(copy['chatClient.history.resetFailed']);
            });
          }

          setStopRequested(false);
          setPendingEdit(undefined);
          resetEnhancer();
          setInput('');
          setData(undefined);
        }}
        designScheme={designScheme}
        setDesignScheme={setDesignScheme}
        selectedElement={selectedElement}
        setSelectedElement={setSelectedElement}
        addToolResult={addToolResult}
        onWebSearchResult={handleWebSearchResult}
      />
    );

    return (
      <>
        {chatView}
        {pendingEdit &&
          !isLoading &&
          !fakeLoading &&
          messages.some((m) => m.role === 'user' && m.id === pendingEdit.messageId) && (
            <ConfirmationDialog
              isOpen
              returnFocusRef={textareaRef}
              title={copy['chatClient.edit.title']}
              description={copy['chatClient.edit.body']}
              confirmLabel={copy['chatClient.edit.append']}
              onClose={() => setPendingEdit(undefined)}
              onConfirm={() => {
                setPendingEdit(undefined);
                draftFromHistory(input ? input + '\n\n' + pendingEdit.text : pendingEdit.text);
              }}
            />
          )}
        {projectIdeMode && projectId && (
          <ChatConflictRecovery
            host={draftHost}
            ack={promptAck}
            conversationId={metadataAiConversationId}
            projectId={projectId}
            viewerId={viewerId}
            input={input}
          />
        )}
      </>
    );
  },
);
