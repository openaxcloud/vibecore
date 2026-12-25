import type { GenerationAdmission } from '~/lib/.server/generation-admission.server';
/* eslint-disable import/order */
import { type ActionFunctionArgs } from 'react-router';
import type { ExplicitRunPermit } from '@vibecore/billing/src/explicit-run';
import { createExplicitRunExecution, type ExplicitRunExecution } from '~/lib/.server/llm/bounded-explicit-run';
import { createDataStream, formatDataStreamPart, generateId, type JSONValue } from 'ai';
import {
  agentMemoryAnnotation,
  persistAgentMemoryCandidate,
  retrieveMemoryForAgentContext,
} from '~/lib/.server/llm/agent-memory';
import {
  AgentExecutorError,
  areParallelSubagentsAvailable,
  buildAgentExecutionAnnotation,
  buildAgentOrchestrationPlan,
  createAgentExecutionContext,
  createAgentPlanContext,
  executeAgentOrchestration,
  executeAgentOrchestrationStream,
  parallelAgentsForBuildTier,
  shouldUseAgentOrchestration,
  type AgentBuildTier,
  type AgentRoleId,
} from '~/lib/.server/llm/agent-orchestration';
import { createAgentPlan } from '~/lib/.server/llm/create-agent-plan';
import { prepareWebReferenceForChat } from '~/lib/.server/web/chat-web-reference';
import { getWebReferenceRateLimitRedis } from '~/lib/.server/web/rate-limit-redis.server';
import { webFetchToolSet } from '~/lib/.server/web/web-fetch-tool';
import { createConnectionRequestDataPart, detectConnectorNeeds } from '~/lib/.server/llm/connector-prompt';
import { buildChatStreamErrorPayload, ChatQuotaError } from './api.chat.quota-error';
import { apiRequest } from '~/lib/enterprise-api.server';
import { reponseAPersister, empreinteReponse, recuTerminalConfirme } from '~/lib/.server/persistance-reponse';
import { demandeAPersister } from '~/lib/.server/persistance-demande';
import { avecSuiviDuTourPartage } from '~/lib/.server/tours-partages.server';
import type { ConnectorDataPart, ExistingAccountConnection } from '~/lib/chat/connector-messages';
import { creerSuiviDeChaine } from '~/lib/.server/llm/chaine-de-generation';
import { BUDGET_PAR_SEGMENT_MS, MAX_RESPONSE_SEGMENTS, MAX_TOKENS, type FileMap } from '~/lib/.server/llm/constants';
import { creerSuiviDeProgression } from '~/lib/.server/llm/progression-a-solder';
import {
  anchoredHistoryDrop,
  computeSelectionCacheKey,
  computeSummaryCacheKey,
  estimateMessagesTokens,
  getMemoizedSelection,
  getMemoizedSummary,
  HISTORY_WINDOW_STEP,
  setMemoizedSelection,
  setMemoizedSummary,
  shouldGenerateSummary,
} from '~/lib/.server/llm/context-optimization';
import { createSummary } from '~/lib/.server/llm/create-summary';
import { getFilePaths, selectContext } from '~/lib/.server/llm/select-context';
import { fournisseurInapte, type ConstatDeTour } from '~/lib/.server/llm/aptitude-fournisseur';
import type { ProviderHealthScope } from '~/lib/.server/llm/provider-health-scope';
import { classifyProviderFailure, echecDeCle, markProviderUnhealthy } from '~/lib/.server/llm/provider-fallback';
import { anthropicCacheStore } from '~/lib/.server/llm/anthropic-cache-als';
import { arbitrerCacheAnthropic } from '~/lib/.server/llm/arbitrage-cache-anthropic';
import { streamText, type Messages, type StreamingOptions } from '~/lib/.server/llm/stream-text';
import { accumulateCacheUsage } from '~/lib/.server/llm/cache-usage';
import { extractPropertiesFromMessage } from '~/lib/.server/llm/utils';
import { checkChatQuota, recordChatUsage, recordProviderMetric } from '~/lib/.server/ai-usage';
import { decisionDeFacturationSurAbandon } from '~/lib/.server/llm/facturation-abandon';
import { CONTINUE_PROMPT } from '~/lib/common/prompts/prompts';
import { refusExpliciteDeFichiers, suiteDuTour } from '~/lib/runtime/annonce-sans-artefact';
import { createStreamTerminal } from '~/lib/runtime/stream-terminal';
import { filterEnabledMcpServers, MCPService } from '~/lib/services/mcpService';
import { loadUserMcpConfig } from '~/lib/.server/mcp/load-config.server';
import { retrieveSkillsForAgentContext } from '~/lib/.server/llm/project-skills';
import { retrieveProjectRulesContext } from '~/lib/.server/llm/project-rules';
import type { ContextAnnotation, ProgressAnnotation } from '~/types/context';
import { classifyStreamError } from '~/types/context';
import type { DesignScheme } from '~/types/design-scheme';
import type { IProviderSetting } from '~/types/model';
import { createScopedLogger } from '~/utils/logger';
import {
  decideTaskHardness,
  boltProviderName,
  isAgentModeRoutingDisabled,
  normalizeAgentSelection,
  resolveAgentRoute,
  type AgentRouteLine,
  type AgentRouteResolution,
} from '~/lib/.server/llm/agent-mode';
import { WORK_DIR } from '~/utils/constants';
import { compterActionsDeFichier } from '~/utils/response-file-actions';
import {
  API_CHAT_PROGRESS_LABELS,
  formatApiChatCopy,
  getApiChatCopy,
  localizeApiChatAgentResultSummary,
  localizeApiChatConflictDescription,
  localizeApiChatModeError,
  localizeApiChatOrchestrationReason,
  localizeApiChatQuotaError,
  localizeApiChatRole,
  localizeApiChatRoleTitle,
  localizeApiChatStreamError,
} from '~/lib/i18n/catalogs/api-chat';
import { localeResponseHeaders, resolveRequestLocale } from '~/lib/i18n/request-locale';

export async function action(args: ActionFunctionArgs) {
  return chatAction(args);
}

let generationReplica: string | undefined;

const logger = createScopedLogger('api.chat');
const RECENT_HISTORY_MESSAGES = 12;
const AGENT_MODES_GATED_PLAN_REASON = 'plan';
const ORCHESTRATION_FALLBACK_SUFFIX = 'Falling back to single-model lanes.';
const ORCHESTRATION_FALLBACK_DIAGNOSTIC = `Sub-agent executor failed. ${ORCHESTRATION_FALLBACK_SUFFIX}`;
const SUMMARY_REUSE_SAME_WINDOW_REASON = 'palier-unchanged';
const SUMMARY_SKIP_RECENT_WINDOW_REASON = 'history-within-recent-window';
const CONTEXT_SELECTION_REUSE_REASON = 'inputs-unchanged';

function parseCookies(cookieHeader: string): Record<string, string> {
  const cookies: Record<string, string> = {};

  /*
   * A malformed percent-encoding (e.g. a stray "%" in any cookie) makes
   * decodeURIComponent throw a URIError. This parser runs before the route's
   * try/catch, so an unguarded throw surfaced as an uncaught 500 on every chat
   * request that carried such a cookie. Fall back to the raw value instead.
   */
  const safeDecode = (raw: string) => {
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  };

  const items = cookieHeader.split(';').map((cookie) => cookie.trim());

  items.forEach((item) => {
    const [name, ...rest] = item.split('=');

    if (name && rest.length > 0) {
      const decodedName = safeDecode(name.trim());
      const decodedValue = safeDecode(rest.join('=').trim());
      cookies[decodedName] = decodedValue;
    }
  });

  return cookies;
}

async function chatAction({ context, request }: ActionFunctionArgs) {
  let clientDisconnected = false;

  const localeResolution = resolveRequestLocale(request);
  const language = localeResolution.language;
  const copy = getApiChatCopy(language);

  const responseHeaders = (initial?: HeadersInit): Headers => {
    const headers = localeResponseHeaders(request, localeResolution);

    new Headers(initial).forEach((value, key) => {
      headers.set(key, value);
    });

    return headers;
  };

  const explicitRunFailure = (error: unknown) =>
    error && typeof error === 'object' && 'code' in error && error.code === 'EXPLICIT_RUN_LIMIT'
      ? { error: true, code: 'EXPLICIT_RUN_LIMIT', message: copy.explicitRunLimit, statusCode: 400, isRetryable: false }
      : undefined;

  const serializeLocalizedStreamError = (error: unknown): string => {
    const explicitFailure = explicitRunFailure(error);

    if (explicitFailure) {
      return JSON.stringify(explicitFailure);
    }

    const payload = buildChatStreamErrorPayload(error);

    if (error instanceof ChatQuotaError) {
      return JSON.stringify(payload);
    }

    return JSON.stringify({
      ...payload,
      message: localizeApiChatStreamError(language, classifyStreamError(error), payload.message),
    });
  };

  /*
   * LE DETECTEUR DE FLUX EST RETIRE, PAS REPARE.
   *
   * L'ancien surveillant d'inactivite (45 s, deux tentatives) avait deux
   * defauts qui se cumulaient :
   *
   *  - sa methode de rafraichissement n'etait appelee NULLE PART. Son horloge
   *    ne repartait jamais : il criait « Stream timeout detected » a 45, 90 et
   *    135 s sur TOUTE generation longue, saine ou non. Mesure du 2026-09-07
   *    sur une generation terminee normalement (`finishReason: stop`, 46 208
   *    jetons) : trois alertes, puis « Max retries reached ».
   *  - et sur expiration il ne faisait qu'ecrire dans le journal : son `stop()`
   *    eteignait la surveillance sans toucher au flux. Aucune recuperation n'a
   *    jamais eu lieu — le nom promettait ce que le code ne faisait pas.
   *
   * Un detecteur qui alerte systematiquement a tort est PIRE qu'absent : il
   * apprend a ignorer ses propres alertes, et il a coute deux enquetes ou on
   * l'a pris pour une cause. Le reparer aurait donne un detecteur juste qui ne
   * fait toujours rien. On le retire ; l'instrumentation posee plus bas mesure
   * ce qui compte reellement — et elle, elle rend des chiffres.
   */

  /*
   * CHRONOMETRE DU FLUX SORTANT.
   *
   * Mesure du 2026-09-07 : sur trois generations sur sept, la reponse HTTP s'est
   * terminee apres ~460 octets en 3 a 7 secondes — les six annotations de
   * progression et rien d'autre — pendant que le serveur continuait a generer
   * sept minutes et facturait 46 208 jetons. L'ecran reste sur « Generating
   * Response 50 % », qui est l'etape 3 sur 6.
   *
   * Ce qui est deja ECARTE, mesure et non suppose :
   *  - nginx : `upstream_response_time` 6,739 s pour un `proxy-read-timeout` de
   *    180 s, statut amont 200 — l'infrastructure n'a pas coupe ;
   *  - la fusion non attendue : un harnais local reproduisant `createDataStream`
   *    avec un premier jeton a 8 s garde le flux OUVERT et livre tout ;
   *  - l'ancien detecteur d'inactivite, qui n'agissait pas.
   *
   * Ces compteurs repondent a la seule question qui reste : l'instant ou
   * `execute` rend la main, compare a l'instant du PREMIER octet de contenu.
   */
  const chronoFlux = {
    debut: Date.now(),
    premierContenuA: 0,
    dernierChunkA: 0,
    octets: 0,
    chunks: 0,
    executeRenduA: 0,
  };

  if (request.signal) {
    const abortHandler = () => {
      clientDisconnected = true;
      logger.warn('Client disconnected - cancelling stream');
    };
    request.signal.addEventListener('abort', abortHandler, { once: true });
  }

  let parsedBody: {
    messages: Messages;
    files: any;
    promptId?: string;
    projectId?: string;

    /*
     * Le fil auquel appartient ce tour, et l'identifiant que le navigateur a
     * donné à la demande. Les deux servent à écrire la demande EN BASE dès la
     * réception, avant le moindre appel au modèle.
     */
    conversationId?: string;
    clientMessageId?: string;
    explicitModelChoice?: unknown;
    explicitRunId?: string;
    contextOptimization: boolean;
    chatMode: 'discuss' | 'build';
    designScheme?: DesignScheme;
    supabase?: {
      isConnected: boolean;
      hasSelectedProject: boolean;
      credentials?: {
        anonKey?: string;
        supabaseUrl?: string;
      };
    };
    maxLLMSteps: number;

    /*
     * Composer power controls (Lite/Economy/Power + boosts). Previously these
     * were UI-only and never reached the server; they now drive the parallel-agent
     * cap, the planner role budget, and the agentic step depth.
     */
    agentPower?: {
      buildTier?: AgentBuildTier;
      highPowerModel?: boolean;
      extendedThinking?: boolean;
      turboMode?: boolean;
    };

    /** Composer "Plan" toggle — force a decompose-and-plan pass even for short prompts. */
    planFirstEnabled?: boolean;

    /*
     * Plan-approval gate (step 2). When the user approves a proposed plan, the
     * client re-submits with planApproved=true + the approved tasks, so the
     * server skips re-planning and executes the approved decomposition directly.
     */
    planApproved?: boolean;
    approvedPlanTasks?: Array<{ title: string; roleId: AgentRoleId }>;

    /*
     * Per-request MCP server allow-list (names). undefined/null = all configured
     * servers (unchanged); [] = none; ['github', …] = only those. Filters which
     * MCP servers' tools the agent can use for THIS message.
     */
    enabledMcpServers?: string[] | null;
  };

  try {
    parsedBody = await request.json();
  } catch {
    /*
     * A malformed JSON body would otherwise throw before the try block below,
     * surfacing as an unhandled 500 instead of a clear 400.
     */
    return new Response(JSON.stringify({ error: true, message: copy.invalidJsonBody }), {
      status: 400,
      headers: responseHeaders({ 'Content-Type': 'application/json' }),
      statusText: 'Bad Request',
    });
  }

  const {
    messages,
    files,
    promptId,
    projectId,
    conversationId,
    clientMessageId,
    explicitModelChoice,
    explicitRunId,
    contextOptimization,
    supabase,
    chatMode,
    designScheme,
    maxLLMSteps,
    agentPower,
    planFirstEnabled,
    planApproved,
    approvedPlanTasks,
    enabledMcpServers,
  } = parsedBody;

  /*
   * LA DEMANDE EST ÉCRITE AVANT LE PREMIER APPEL AU MODÈLE.
   *
   * Mesuré en production le 2026-09-23 : une commande envoyée à 18:09:03, l'onglet
   * mis en arrière-plan, et rien dans `AiMessage` — ni la réponse, NI LA QUESTION.
   * Le fil est poussé par le navigateur pendant le flux ; Safari suspend l'onglet,
   * les envois cessent, et le tour ne laisse aucune trace.
   *
   * Cette écriture ne sauve pas le tour — c'est l'étape 2 — mais elle supprime la
   * perte de données. L'API dérive l'identifiant d'un message de
   * `sha256(conversationId:clientId)` et fait un `upsert` : le serveur et le
   * navigateur écrivent donc la MÊME ligne, jamais deux.
   *
   * `await` volontaire : « avant tout appel au modèle » n'a de sens que si on
   * l'attend. Le coût est d'un aller-retour, et l'échec ne bloque JAMAIS le tour.
   */
  let beforeEffect:
    | ((
        kind: 'tool-dispatch' | 'accounting' | 'provider-metric' | 'transcript' | 'agent-memory',
        transcript?: { hash: string; clientId: string },
      ) => Promise<string | undefined>)
    | undefined;

  const injected = context.generationAdmission as GenerationAdmission | undefined;

  const admission =
    injected ??
    (process.env.VC_QUALIFY_GENERATION_ADMISSION === '1'
      ? {
          async begin(req: Request, input: { projectId?: string; conversationId?: string; clientMessageId?: string }) {
            const { projectId, conversationId, clientMessageId } = input;
            const internal = process.env.INTERNAL_API_SHARED_SECRET || process.env.WORKSPACE_MANAGER_SHARED_SECRET;

            if (!projectId || !conversationId || !clientMessageId || !internal) {
              return { code: 'GENERATION_SCOPE_UNCONFIRMED' };
            }

            const bytes = new TextEncoder().encode(JSON.stringify(parsedBody));
            const fingerprint = Buffer.from(await crypto.subtle.digest('SHA-256', bytes)).toString('hex');

            const record = (effect?: {
              sequence: number;
              kind: 'tool-dispatch' | 'accounting' | 'provider-metric' | 'transcript' | 'agent-memory';
              transcript?: { hash: string; clientId: string };
            }) =>
              apiRequest<{ decision: string; dispatch?: string }>(
                req,
                `/projects/${encodeURIComponent(projectId)}/ai/conversations/${encodeURIComponent(conversationId)}/admission`,
                {
                  method: 'POST',
                  headers: { 'x-vibecore-internal': internal },
                  body: JSON.stringify({
                    clientMessageId,
                    fingerprint,
                    replica: (generationReplica ??= crypto.randomUUID()),
                    effect,
                  }),
                },
              );

            const result = await record();

            if (result.decision !== 'accepted') {
              return {
                code:
                  result.decision === 'closed' ? 'GENERATION_ADMISSION_CLOSED' : 'GENERATION_ALREADY_OR_UNCONFIRMED',
              };
            }

            // There is no durable producer seal for detached tools yet. Leave the row outstanding.
            let sequence = 0;

            beforeEffect = async (kind, transcript) => {
              const row = await record({ sequence: ++sequence, kind, transcript });

              if (
                row.decision !== 'recorded' ||
                ((kind === 'provider-metric' || kind === 'transcript' || kind === 'agent-memory') && !row.dispatch)
              ) {
                throw new Error('GENERATION_EFFECT_UNCONFIRMED');
              }

              return row.dispatch;
            };

            return { afterTerminal: () => Promise.resolve() };
          },
        }
      : undefined);

  let reachedNormalTerminal = false;
  let admitted: { afterTerminal(): Promise<void> } | undefined;

  if (admission !== undefined) {
    const receipt = await admission
      .begin(request, { projectId, conversationId, clientMessageId })
      .catch(() => undefined);

    if (!receipt?.afterTerminal) {
      const code = receipt?.code ?? 'GENERATION_ADMISSION_UNAVAILABLE';
      return Response.json(
        { code, isRetryable: false },
        { status: code === 'GENERATION_ALREADY_OR_UNCONFIRMED' ? 409 : 503, headers: responseHeaders() },
      );
    }

    admitted = { afterTerminal: receipt.afterTerminal };
  }

  // Detached accounting can outlive the socket and the last provider frame.
  const pendingTurnEffects: Promise<boolean>[] = [];

  function observeTurnEffect<T>(
    start: (effectDispatch?: string) => Promise<T>,
    kind: 'provider-metric' | 'accounting' = 'accounting',
  ) {
    const effect = beforeEffect ? beforeEffect(kind).then(start) : start();

    if (admitted) {
      pendingTurnEffects.push(
        effect.then(
          () => true,
          () => false,
        ),
      );
    }

    return effect;
  }

  function recordTurnUsage(input: Parameters<typeof recordChatUsage>[0]) {
    return observeTurnEffect(() => recordChatUsage(input));
  }

  async function effectHeadersForBody(
    body: string,
    clientId: string,
    kind: 'agent-memory' | 'transcript' = 'transcript',
  ) {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };

    if (beforeEffect) {
      const hash = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body))).toString('hex');
      const dispatch = await beforeEffect(kind, { hash, clientId });
      const internal = process.env.INTERNAL_API_SHARED_SECRET || process.env.WORKSPACE_MANAGER_SHARED_SECRET;

      if (!dispatch || !internal) {
        throw new Error('GENERATION_EFFECT_UNCONFIRMED');
      }

      headers['x-vc-effect-dispatch'] = dispatch;
      headers['x-vibecore-internal'] = internal;
    }

    return headers;
  }

  const demande = demandeAPersister({ conversationId, clientMessageId, messages });

  if (demande && projectId) {
    try {
      const body = JSON.stringify({
        messages: [{ clientId: demande.clientId, role: 'user', content: demande.content }],
      });
      await apiRequest(request, `/projects/${projectId}/ai/conversations/${demande.conversationId}/transcript`, {
        method: 'PUT',
        redirectOn401: false,
        headers: await effectHeadersForBody(body, demande.clientId),
        body,
      });
    } catch (error) {
      logger.warn(
        JSON.stringify({
          event: 'chat.demande.non-persistee',
          projectId,
          conversationId: demande.conversationId,
          raison: String((error as Error)?.message ?? error).slice(0, 200),
        }),
      );
    }
  }

  /*
   * Normalise the per-request MCP allow-list: a real array (possibly empty) of
   * strings applies as a filter; anything else (missing/malformed) → null = no
   * override so all configured servers stay enabled.
   */
  const resolvedEnabledMcpServers = Array.isArray(enabledMcpServers)
    ? enabledMcpServers.filter((name): name is string => typeof name === 'string')
    : null;

  /*
   * Tool-loop step cap actually applied to streamText. Overridden below by the
   * user's server-persisted setting when available (the client value is unvalidated).
   */
  let resolvedMaxSteps = maxLLMSteps;

  const cookieHeader = request.headers.get('Cookie');

  /*
   * A malformed `apiKeys` / `providers` cookie (corrupted, truncated, or
   * tampered) would make JSON.parse throw synchronously here — before the
   * try/catch below — surfacing as an unhandled 500 that leaks the raw
   * SyntaxError. Parse defensively and fall back to empty objects instead.
   */
  const parsedCookies = parseCookies(cookieHeader || '');

  const safeParseCookieJson = <T>(raw: string | undefined, label: string): T => {
    if (!raw) {
      return {} as T;
    }

    try {
      return JSON.parse(raw) as T;
    } catch {
      logger.warn(`Ignoring malformed "${label}" cookie`);
      return {} as T;
    }
  };

  const apiKeys = safeParseCookieJson<Record<string, string>>(parsedCookies.apiKeys, 'apiKeys');
  const providerSettings = safeParseCookieJson<Record<string, IProviderSetting>>(parsedCookies.providers, 'providers');

  /*
   * AGM mode routing (control plane): resolve (mode, High effort, Turbo) into
   * the concrete provider+model from the api's ACTIVE routing card BEFORE any
   * streaming starts, so an unauthorized mode is refused with a clean 403 (never
   * a silent downgrade) and the model decision comes from config, not the client.
   */
  const agentSelection = normalizeAgentSelection(agentPower);

  let agentRoute: AgentRouteResolution | undefined;

  let explicitRun: ExplicitRunExecution | undefined;
  let explicitPermit: ExplicitRunPermit | undefined;

  if (explicitModelChoice !== undefined) {
    try {
      if (!projectId || !explicitRunId || agentPower?.extendedThinking || planFirstEnabled || planApproved) {
        throw new Error(copy.explicitRunRefused);
      }

      explicitPermit = await apiRequest<ExplicitRunPermit>(
        request,
        `/projects/${encodeURIComponent(projectId)}/agent/explicit-run`,
        {
          method: 'POST',
          redirectOn401: false,
          body: JSON.stringify({ runId: explicitRunId, choice: explicitModelChoice, ...agentSelection }),
        },
      );
      explicitRun = createExplicitRunExecution(explicitPermit);
      agentRoute = {
        routingVersion: explicitPermit.routingVersion,
        mode: 'lite',
        plan: 'validated',
        base: {
          lineKey: explicitPermit.lineKey,
          provider: explicitPermit.provider,
          model: explicitPermit.model,
          multiplier: explicitPermit.multiplier,
        },
      };
    } catch (error) {
      // Do not leak backend/provider details, and never silently fall back to Auto.
      return new Response(
        JSON.stringify({
          error: true,
          code: 'EXPLICIT_RUN_REFUSED',
          isRetryable: false,
          message: copy.explicitRunRefused,
        }),
        {
          status: error instanceof Response ? error.status : 400,
          headers: responseHeaders({ 'Content-Type': 'application/json' }),
        },
      );
    }
  }

  if (!explicitRun && !isAgentModeRoutingDisabled()) {
    const routeResult = await resolveAgentRoute({
      projectId,
      selection: agentSelection,
      cookieHeader: cookieHeader ?? undefined,
    });

    if (routeResult.ok === false) {
      logger.info(
        JSON.stringify({ event: 'agent-mode.refused', projectId, code: routeResult.code, mode: agentSelection.mode }),
      );

      return new Response(
        JSON.stringify({
          error: true,
          code: routeResult.code,
          message: localizeApiChatModeError(language, routeResult.message),
        }),
        {
          status: routeResult.statusCode,
          headers: responseHeaders({ 'Content-Type': 'application/json' }),
          statusText: 'Forbidden',
        },
      );
    }

    if (routeResult.ok === true) {
      agentRoute = routeResult.route;
    }

    // ok === 'unavailable' → legacy fallback: tags/DEFAULT_MODEL keep working.
  }

  /*
   * Escalation + final target: High effort only escalates on genuinely hard
   * tasks (heuristic gate + the card's classifier line as confirmer), so the
   * surcharge is never systematic. Decided once per request; continuations
   * reuse the same line.
   */
  let agentTargetLine: AgentRouteLine | undefined = agentRoute?.base;
  let agentEscalated = false;

  /*
   * LE REPLI EST CELUI DE LA CARTE, ET IL EST DIT. Mesuré le 2026-09-28 en
   * production : Anthropic écarté, le tour partait sur `gpt-4.1` — pris dans une
   * chaîne codée en dur, pas dans la carte — sans un mot pour l'utilisateur.
   * `null` : la carte ne déclare pas de repli, on garde le modèle demandé et son
   * erreur réelle. `undefined` : pas de carte (API injoignable), chaîne
   * historique, et la bascule reste déclarée.
   */
  const repliDeCarte = agentRoute
    ? agentRoute.fallback
      ? { provider: boltProviderName(agentRoute.fallback.provider), model: agentRoute.fallback.model }
      : null
    : undefined;

  let basculeVersRepli = false;
  let agentHardnessDecidedBy: 'heuristic' | 'llm' | undefined;

  let agentClassifierUsage: { provider: string; model: string; inputTokens: number; outputTokens: number } | undefined;

  /*
   * UNE SEULE FACTURE PAR TOUR. `onFinish` et `onError` peuvent s'exécuter tous
   * les deux — la note du compteur de chaîne le dit — et depuis que le chemin
   * d'abandon facture aussi, rien n'empêcherait plus le tour d'être porté deux
   * fois au registre. La sous-facturation coûte à l'exploitant ; la double
   * facturation coûte à l'utilisateur, ce qui est pire.
   */
  let tourDejaFacture = false;

  /*
   * UN SEUL IDENTIFIANT DE MESSAGE POUR TOUT LE TOUR.
   *
   * Le SDK génère `messageId: generateMessageId()` à CHAQUE appel `streamText`
   * et à chaque frontière d'étape outil, et pousse la part `start_step` dans le
   * flux sans condition.
   *
   * Vérifié le 2026-09-10 sur `ai@4.3.16` : `node_modules/ai/dist/index.mjs`
   * ligne 5989 (`messageId: generateMessageId()`), ligne 5969
   * (`nextStepType === "continue" ? messageId : generateMessageId()`).
   * ⚠️ Ces numéros valent POUR CETTE VERSION : une montée de `ai` les décale
   * sans rien casser, et le lecteur suivant lirait autre chose. La version et la
   * date sont donc portées ici — c'est ce qui rend la référence vérifiable au
   * lieu de vieillissante. Côté client, `processChatResponse` fait `message.id =
   * value.messageId` en plein flux (@ai-sdk/ui-utils). Une continuation étant
   * un NOUVEL appel `streamText` fusionné dans le MÊME flux, l'identifiant du
   * message d'assistant CHANGEAIT à la couture.
   *
   * Deux conséquences mesurées, toutes deux de type perte/duplication :
   *
   *   - `StreamingMessageParser` indexe son état par identifiant de message.
   *     Identifiant neuf = état neuf = position 0 = RE-PARSE de tout le texte
   *     déjà reçu : la réponse apparaît deux fois, un second artefact s'ouvre
   *     sous un `ActionRunner` neuf, et les actions `shell` du segment 1 — dont
   *     `npm install` et le démarrage du serveur — sont RELANCÉES ;
   *   - la transcription est upsertée sur `sha256(conversationId:message.id)`.
   *     Identifiant neuf = nouvelle LIGNE au lieu d'une mise à jour, et la
   *     moitié tronquée du segment 1 reste en base pour toujours.
   *
   * Un identifiant fixe pour le tour ferme les deux d'un coup. Il doit être
   * unique par TOUR et non par conversation : c'est la clé d'upsert de la
   * transcription, deux tours de la même conversation ne peuvent pas la
   * partager.
   */
  const identifiantDuMessageDeReponse = generateId();

  const cumulativeUsage = {
    completionTokens: 0,
    promptTokens: 0,
    totalTokens: 0,

    /*
     * Prompt-cache hit accounting (proves the caching from the Anthropic wire
     * middleware / OpenAI automatic caching is actually landing). `cachedPromptTokens`
     * are input tokens served from cache (~10% price); `cacheWriteTokens` are the
     * one-time write cost. Best-effort — populated from provider metadata when the
     * provider surfaces it, otherwise stays 0.
     */
    cachedPromptTokens: 0,
    cacheWriteTokens: 0,
  };

  /*
   * Real continuation counter. The previous bound used `stream.switches` from
   * SwitchableStream, but streaming now flows through mergeIntoDataStream and
   * `switchSource()` is never called — so `stream.switches` stayed 0 forever and
   * a model that kept finishing with finishReason==='length' recursed without
   * limit (runaway provider calls + token billing). This counter is incremented
   * on each continuation and capped at MAX_RESPONSE_SEGMENTS.
   */
  let continuationSegments = 0;
  let terminalReported = false;
  let terminalFinishReason: ReturnType<typeof createStreamTerminal>['finishReason'] | undefined;

  /*
   * LA CHAÎNE DE GÉNÉRATION DOIT SURVIVRE À `execute`.
   *
   * Défaut mesuré le 2026-09-07 et reproduit sur un harnais local : le SDK ferme
   * le flux dès qu'`execute` a rendu la main ET que les flux déjà fusionnés sont
   * épuisés. Or la continuation (`onFinish` → `streamText` →
   * `mergeIntoDataStream`) fusionne son segment APRÈS ce moment. Le SDK avale
   * alors la fusion en silence — son `safeEnqueue` attrape et jette — pendant
   * que le fournisseur continue de générer et que l'organisation est facturée.
   *
   * Harnais : un `merge()` appelé 1,5 s après le retour d'`execute` n'est jamais
   * livré, sans erreur ni exception.
   *
   * Sur sept générations réelles, les trois qui dépassaient la limite de jetons
   * — donc qui continuaient — ont vu leur réponse HTTP se terminer 6 à 9 minutes
   * AVANT la fin de la génération : 457 à 64 881 octets livrés pour 46 208 à
   * 65 390 jetons produits. Les deux qui tenaient en un seul segment se sont
   * terminées à la seconde près avec leur génération. L'utilisateur voyait
   * « Generating Response 50 % » figé.
   *
   * On compte donc les générations EN VOL : `execute` ne rend la main que
   * lorsqu'il n'en reste aucune.
   */
  /*
   * LA BORNE COUVRE LA CHAÎNE ENTIÈRE, PAS UN SEGMENT.
   *
   * Elle valait 12 minutes, et son propre commentaire disait déjà pourquoi
   * c'était trop peu : « la plus longue génération saine mesurée tenait 215 s,
   * et huit segments peuvent légitimement s'enchaîner ». Huit continuations
   * (`MAX_RESPONSE_SEGMENTS`) plus l'appel initial font NEUF appels
   * fournisseur, et `attendre()` arme son délai UNE fois, juste après le
   * premier merge, sans jamais le ré-armer entre segments : les 12 minutes
   * couvraient donc les neuf. Sous-dimensionnée d'un facteur 2,4 par sa propre
   * prémisse.
   *
   * Ce que coûtait le dépassement sur une génération SAINE : `execute` rend la
   * main, la branche `delaiDepasse` écrit une progression terminale, le client
   * la compte comme une fin de tour et appelle `stop()` — l'agent s'arrête au
   * milieu d'un fichier pendant que le fournisseur continue de produire, et de
   * facturer, dans le vide.
   *
   * La borne reste là pour l'ANOMALIE — un `onFinish` qui ne vient jamais ne
   * doit pas transformer un écran figé en requête sans fin — mais elle est
   * désormais dérivée du nombre de segments autorisés, donc elle suit
   * automatiquement toute modification de `MAX_RESPONSE_SEGMENTS`.
   */
  const suiviDeChaine = creerSuiviDeChaine((MAX_RESPONSE_SEGMENTS + 1) * BUDGET_PAR_SEGMENT_MS, request.signal);

  /*
   * JALONS DE `onFinish` — NOMMER L'`await` QUI NE REND JAMAIS LA MAIN.
   *
   * Mesuré le 2026-09-08 : `chat.completion.usage` à 23:56:58 avec
   * `finishReason: stop`, puis SEPT MINUTES de silence jusqu'à la garde de
   * chaîne (`enVol: 1`). Le fournisseur avait fini ; c'est `onFinish` qui
   * n'atteignait jamais son `finally`.
   *
   * Trois candidats visibles ont été écartés par lecture de leurs bornes —
   * `recordChatUsage` (15 s), `persistAgentMemoryCandidate` → `apiRequest`
   * (30 s), et la fermeture MCP (non bornée, mais liste vide : zéro trace MCP
   * dans les journaux de la soirée). Aucune quatrième hypothèse n'a été
   * fabriquée pour combler le trou — on mesure.
   *
   * Un jalon À L'ENTRÉE, avant tout `await`, et un après chaque étape. Sans
   * celui d'entrée, un blocage entre l'entrée et le relevé d'usage rendrait le
   * même silence qu'aujourd'hui et on aurait instrumenté pour rien.
   *
   * Le nom d'événement est une CHAÎNE LITTÉRALE, pas un identifiant : un nom de
   * fonction ne survit pas à la minification et ne prouverait rien dans l'image
   * servie.
   */
  const jalonOnFinish = (etape: string, extra?: Record<string, unknown>) => {
    logger.info(
      JSON.stringify({
        event: 'chat.onfinish.jalon',
        projectId,
        segment: continuationSegments,
        etape,
        ...(extra ?? {}),
      }),
    );
  };

  /*
   * Model routing (Vague C) continuation consistency. When the request opted into
   * Auto, the first segment's `streamText` resolves 'auto' to a CONCRETE model and
   * reports it here via `onModelDecision`. Every auto-continuation segment then
   * reuses this exact id in its `[Model: …]` prefix instead of re-sending 'auto'
   * — so the model can never flip mid-generation (the CONTINUE_PROMPT classifies
   * differently from the original turn) and the prompt cache stays warm. For an
   * explicit (non-Auto) selection this stays the selected id, a no-op.
   */
  let routedTurnModel: string | undefined;
  let routedTurnProvider: string | undefined;
  let routedTurnHealthScope: ProviderHealthScope | undefined;

  /*
   * F18 — provider-request latency anchor. Reset right before each streamText() so
   * the elapsed time to the terminal finish (or error) is the provider call's
   * duration, recorded per outcome for the admin p95/error-rate metrics.
   */
  let providerCallStartedAt = Date.now();

  /*
   * Whether ANY segment of this build produced a `<boltAction type="file">` —
   * i.e. the model actually emitted files, not just prose. A weak model
   * (gpt-3.5) often narrates the plan and emits nothing applicable; without this
   * the run "completes" silently with no app and a PENDING preview. Accumulated
   * across continuation segments and checked at every terminal exit.
   */
  /*
   * UN COMPTE, PAS UN BOOLÉEN. Le drapeau disait « au moins un fichier » : assez
   * pour afficher un message, pas assez pour le critère d'aptitude d'un
   * fournisseur, qui raisonne sur un NOMBRE. Passer `1` pour « au moins un »
   * aurait fait décider un repli sur une mesure qu'on n'a pas faite. Le booléen
   * en est maintenant DÉRIVÉ partout où il servait — une seule vérité pour un
   * seul fait.
   */
  let fichiersEmis = 0;

  /*
   * Le texte de TOUS les segments du tour, tel que le serveur l'a produit : il
   * est écrit en base à la fin du tour, que le navigateur soit encore là ou non
   * (`persistance-reponse.ts`).
   */
  let contenuDuTour = '';

  const encoder: TextEncoder = new TextEncoder();

  let progressCounter: number = 1;

  try {
    /*
     * Per-request instance — NOT the shared singleton. This request loads THIS
     * user's MCP servers (config, tools and credential-bearing clients are
     * instance state); a shared instance would leak one tenant's tools and
     * credentials into another tenant's concurrent chat. Closed on disconnect
     * and on completion below.
     */
    const mcpService = new MCPService(language);
    request.signal?.addEventListener('abort', () => void mcpService.close(), { once: true });

    /*
     * Audit C2/H7 — load this user's MCP servers (marketplace installs merged
     * with their manually-configured "Configuration" tab servers) and feed
     * them into the runtime before tools are read below. Previously the
     * runtime only saw whatever the Configuration tab last pushed via
     * /api/mcp-update-config, so marketplace installs never reached the agent.
     * We only refresh when there is something to load (or to clear), to avoid
     * tearing down and rebuilding clients on every message needlessly.
     */
    try {
      if (!explicitRun) {
        const { mcpConfig, maxLLMSteps: serverMaxLLMSteps } = await loadUserMcpConfig(request);

        /*
         * Prefer the user's server-persisted step cap (clamped 1–50 at save time)
         * over the unvalidated client value, so the saved Configuration-tab setting
         * actually governs tool-loop depth and bounds runaway tool loops.
         */
        if (typeof serverMaxLLMSteps === 'number' && Number.isFinite(serverMaxLLMSteps)) {
          resolvedMaxSteps = Math.max(1, Math.min(50, Math.floor(serverMaxLLMSteps)));
        }

        /*
         * Per-request MCP server toggle: drop servers the user disabled for this
         * message BEFORE they're connected, so their tools never reach the LLM and
         * no transport is opened for them. undefined = no override (all kept).
         */
        const effectiveMcpConfig = filterEnabledMcpServers(mcpConfig, resolvedEnabledMcpServers);

        if (Object.keys(effectiveMcpConfig.mcpServers).length > 0 || mcpService.configuredServerCount > 0) {
          await mcpService.updateConfig(effectiveMcpConfig);
        }
      }
    } catch (error) {
      logger.warn('Failed to load MCP config for chat request', error);
    }

    /*
     * Extended-thinking boost (composer power control): give the agent a deeper
     * tool/iteration budget so it can plan + self-correct over more steps. Applied
     * on top of the resolved cap, still bounded at 50 so it can't run away.
     */
    if (agentPower?.extendedThinking) {
      resolvedMaxSteps = Math.min(50, Math.max(resolvedMaxSteps, resolvedMaxSteps + 4));
    }

    const totalMessageContent = messages.reduce((acc, message) => acc + message.content, '');
    logger.debug(`Total message length: ${totalMessageContent.split(' ').length}, words`);

    /*
     * Billing floor for providers that don't report streaming usage. xAI (and some
     * OpenAI-compatible endpoints) return promptTokens=0 on streamed generations
     * (they ignore stream_options.include_usage), so charging `usage.promptTokens`
     * verbatim would bill 0 input tokens for a real generation — a credit leak. This
     * char/4 estimate (same basis as the pre-flight quota check) is the fallback used
     * when the provider under-reports, so no provider gets its generations for free.
     * A floor, not exact accounting (it excludes the system prefix, like the pre-flight).
     */
    const estimatedInputTokens = Math.ceil((totalMessageContent.length / 4) * 1.2);

    let lastChunk: string | undefined = undefined;

    // Même garde atomique que flushUsage : aucune seconde écriture du tour.
    const solderUsageConnu = (code: string) => {
      const factureAbandon = decisionDeFacturationSurAbandon({
        dejaFacture: tourDejaFacture,
        projectId,
        usage: cumulativeUsage,
        abandonneParLeClient: code === 'STREAM_ABORTED' || code === 'CHAIN_DEADLINE',
      });

      if (factureAbandon.facturer) {
        const projetFacture = factureAbandon.projectId;

        tourDejaFacture = true;

        logger.info(
          JSON.stringify({
            event: 'chat.completion.usage',
            projectId,
            chatMode,
            finishReason: code === 'CHAIN_DEADLINE' ? 'chain-deadline' : factureAbandon.finishReason,
            partiel: true,
            promptTokens: cumulativeUsage.promptTokens,
            completionTokens: cumulativeUsage.completionTokens,
            totalTokens: cumulativeUsage.totalTokens,
          }),
        );

        void recordTurnUsage({
          projectId: projetFacture,
          provider: routedTurnProvider ?? 'unknown',
          model: routedTurnModel ?? 'unknown',
          inputTokens: cumulativeUsage.promptTokens,
          outputTokens: cumulativeUsage.completionTokens,
          finishReason: code === 'CHAIN_DEADLINE' ? 'chain-deadline' : factureAbandon.finishReason,
          cookieHeader: request.headers.get('Cookie') ?? undefined,
          source: 'chat',
          ...(explicitPermit
            ? {
                agentRouting: {
                  mode: explicitPermit.lineKey,
                  highEffort: false,
                  escalated: false,
                  turbo: false,
                  lineKey: 'lite',
                  explicitRunId: explicitPermit.runId,
                  source: 'chat',
                },
              }
            : {}),
        }).catch(() => undefined);
      }
    };

    const dataStream = createDataStream({
      /*
       * Le tour reste OUVERT dans le registre des tours tant qu'`execute` court —
       * et `execute` attend la fin de toute la chaîne du tour (`enVol`). C'est ce
       * que le serveur attend avant de s'arrêter (`server.mjs`, tours-en-cours).
       */
      execute: avecSuiviDuTourPartage(projectId, async (dataStream) => {
        /*
         * Scope a per-request Anthropic cache tally to this execute's async
         * context. The provider's wire reader (spawned during streamText below)
         * accumulates the off-wire cache_read/creation tokens here — the ones
         * @ai-sdk/anthropic@0.0.39 drops — so flushUsage can fold them into the
         * normalized telemetry. enterWith (not run) avoids re-indenting the whole
         * body; each concurrent request runs execute in its own async context.
         */
        anthropicCacheStore.enterWith({ read: 0, write: 0 });

        /*
         * C1.b.4 — Pre-flight quota check. We over-estimate (×1.2) on
         * char/4 so a chat that would clip the limit by a hair is
         * rejected up front rather than mid-stream. Fail-open inside
         * checkChatQuota when the api is unreachable; the post-stream
         * recordChatUsage call will still try to charge the ledger.
         */
        /*
         * Turbo / high-power are paid-plan-only premium modes (Replit parity).
         * Resolved from the quota check's plan below; fail-open (stays true) so an
         * unknown/degraded plan lookup NEVER blocks a paying user's request.
         */
        let premiumModesEligible = true;

        if (projectId) {
          const quota = await checkChatQuota({
            projectId,
            estimatedInputTokens,
            cookieHeader: cookieHeader ?? undefined,
          });

          if (!quota.ok) {
            const quotaMessage = localizeApiChatQuotaError(language, quota.code, quota.message);

            logger.warn(
              JSON.stringify({
                event: 'chat.quota.blocked',
                projectId,
                code: quota.code,
                statusCode: quota.statusCode,
              }),
            );
            dataStream.writeData({
              type: 'progress',
              label: API_CHAT_PROGRESS_LABELS.quotaExceeded,
              status: 'complete',
              order: progressCounter++,
              message: quotaMessage,
            } satisfies ProgressAnnotation);
            dataStream.writeMessageAnnotation({
              type: 'error',
              value: {
                code: quota.code,
                statusCode: quota.statusCode,
                message: quotaMessage,
              },
            });

            /*
             * Release this request's MCP clients before the throw below, mirroring
             * the portfolio fast-path exit; otherwise the stdio children / HTTP
             * transports leak on every quota-blocked request.
             */
            await mcpService.close().catch((closeError) => {
              logger.warn(
                `failed to close MCP clients on quota block: ${
                  closeError instanceof Error ? closeError.message : closeError
                }`,
              );
            });

            /*
             * Throw (instead of returning a clean 200) so the AI SDK emits a real
             * stream error part. Without it useChat.onError never fires and the
             * client shows no "Quota Exceeded" alert — the agent appears to stall
             * silently. createDataStream's onError serialises this into a payload
             * Chat.client.handleError can parse.
             */
            throw new ChatQuotaError(quotaMessage, quota.statusCode, quota.code);
          }

          /*
           * Premium-mode (Turbo / high-power) eligibility from the resolved plan.
           * Mirrors premiumAgentModesEligible in @vibecore/billing: only the
           * unambiguous free/Starter tier is ineligible; an absent byok payload
           * leaves premium modes enabled (fail-open).
           */
          premiumModesEligible = quota.byok ? quota.byok.plan !== 'free' && quota.byok.plan !== 'starter' : true;

          /*
           * C1.b.6 — Force managed keys. When the org plan disallows BYOK,
           * strip the user-supplied apiKeys cookie so the provider modules
           * fall back to ANTHROPIC_API_KEY / OPENAI_API_KEY / ... from the
           * pod env. This closes the loop where a user could paste their
           * own key into the Bolt UI, consume vibecore's per-org quota,
           * but pay their own provider — leaving our cost ledger out of
           * sync with our quotas.
           */
          if (quota.byok && !quota.byok.allowed) {
            const userKeyCount = Object.keys(apiKeys).length;

            if (userKeyCount > 0) {
              logger.info(
                JSON.stringify({
                  event: 'chat.byok.overridden',
                  projectId,
                  plan: quota.byok.plan,
                  reason: quota.byok.reason,
                  userKeyCount,
                }),
              );

              for (const key of Object.keys(apiKeys)) {
                delete apiKeys[key];
              }
            }
          }

          /*
           * C1.b.7 — Surface the headroom payload so the front-end can render
           * "X tokens left" / "Y messages left this month" hints without
           * making a second round-trip. byok policy is included so the UI
           * can show a "managed mode" badge or hide the BYOK settings panel.
           */
          if (
            quota.inputTokensRemaining !== undefined ||
            quota.messagesRemaining !== undefined ||
            quota.byok !== undefined
          ) {
            const byokPayload = quota.byok
              ? { allowed: quota.byok.allowed, reason: quota.byok.reason, plan: quota.byok.plan }
              : null;
            dataStream.writeMessageAnnotation({
              type: 'quota',
              value: {
                inputTokensRemaining: quota.inputTokensRemaining ?? null,
                messagesRemaining: quota.messagesRemaining ?? null,
                byok: byokPayload,
              },
            });
          }
        }

        /*
         * Creation requests must reach the normal generator with their full brief.
         * A keyword-matched static portfolio used to return here before generation,
         * ignoring language/features and even treating internal "for them" prose
         * as the owner's name. Quota checks above still apply to every request.
         */
        const filePaths = getFilePaths(files || {});

        let filteredFiles: FileMap | undefined = undefined;
        let summary: string | undefined = undefined;
        let messageSliceId = 0;

        if (!explicitRun && beforeEffect) {
          await beforeEffect('tool-dispatch');
        }

        const processedMessages = explicitRun
          ? [...messages]
          : await mcpService.processToolInvocations(messages, dataStream);

        /*
         * Écrit la réponse complète du serveur sur la ligne du navigateur (même
         * `clientId`, `upsert` côté API). N'interrompt JAMAIS le tour : un échec
         * est journalisé, la fin du tour continue.
         */
        const persisterLaReponseDuServeur = async (terminalReceipt?: ReturnType<typeof createStreamTerminal>) => {
          const reponse = reponseAPersister({
            conversationId: demande?.conversationId,
            clientId: identifiantDuMessageDeReponse,
            contenu: contenuDuTour,
            terminalObserved: Boolean(terminalReceipt),
          });

          if (!reponse || !projectId) {
            return;
          }

          try {
            const body = JSON.stringify({
              messages: [{ clientId: reponse.clientId, role: 'assistant', content: reponse.content, terminalReceipt }],
            });
            const stored = await apiRequest<{ messages?: unknown; syncResults?: Array<{ stale: boolean }> }>(
              request,
              `/projects/${projectId}/ai/conversations/${reponse.conversationId}/transcript`,
              {
                method: 'PUT',
                redirectOn401: false,
                headers: await effectHeadersForBody(body, reponse.clientId),
                body,
              },
            );
            logger.info(
              JSON.stringify({
                event:
                  terminalReceipt && !recuTerminalConfirme(terminalReceipt, stored?.messages)
                    ? 'chat.reponse.terminale.non-confirmee'
                    : 'chat.reponse.persistee',
                projectId,
                caracteres: reponse.content.length,
                terminalReceiptConfirmed: terminalReceipt
                  ? recuTerminalConfirme(terminalReceipt, stored?.messages)
                  : undefined,
                stale: stored?.syncResults?.some((result) => result.stale) ?? false,
              }),
            );
          } catch (error) {
            logger.warn(
              JSON.stringify({
                event: 'chat.reponse.non-persistee',
                projectId,
                erreur: error instanceof Error ? error.message : String(error),
              }),
            );
          }
        };

        /*
         * Une bascule de fournisseur est DITE : annotation sur le message (rendue
         * dans la bulle) et journal. Une seule fois par tour, même si la
         * continuation rebascule.
         */
        const declarerBascule = (bascule: {
          depuis: { provider: string; model: string };
          vers: { provider: string; model: string };
          motif: string;
        }) => {
          const premiere = !basculeVersRepli;
          basculeVersRepli = true;

          logger.warn(JSON.stringify({ event: 'chat.fournisseur.bascule', projectId, ...bascule }));

          if (premiere) {
            dataStream.writeMessageAnnotation({
              type: 'basculeFournisseur',
              ...bascule,
            } satisfies ContextAnnotation);
          }
        };

        /*
         * Stable per-conversation id: the project id when present, else the first
         * message id (unchanged across a conversation). Drives A1's context-selection
         * memo and A7's provider cache-affinity key. Falls back to undefined when
         * neither exists (memo/affinity simply disabled — no regression).
         */
        const conversationId = projectId || processedMessages[0]?.id;

        /*
         * BUG-AGENT-WEBCLONE-001 — « clone volt-watt.com » : read the site FIRST.
         * When the last user message names a public URL, fetch it server-side
         * (SSRF-guarded, same guard as /api/web-search), crawl its navigation on a
         * clone request, and hand the observed content to the generating model
         * (trailing context) AND to the planner + specialist lanes (appended to
         * the last user message — they only see message text). Before this, no
         * path ever read the site: the model claimed « no network », and the lanes
         * reported an analysis of pages nobody had fetched. Fail-open: an
         * unreachable site is reported in the block, never an error here.
         */
        /*
         * Un SEUL client Redis pour les DEUX chemins de lecture de sites : la
         * référence automatique ci-dessous et l'outil `fetch_web_page` plus bas.
         * Le même client veut dire la même clé, donc un seul budget par projet —
         * pas un budget par chemin.
         */
        const webReferenceRedis = explicitRun
          ? null
          : await getWebReferenceRateLimitRedis(
              context.cloudflare?.env as unknown as Record<string, string | undefined> | undefined,
            );

        const { messagesForAgents, webReferenceContext, webReferenceContextForContinuation } = explicitRun
          ? {
              messagesForAgents: processedMessages,
              webReferenceContext: undefined,
              webReferenceContextForContinuation: undefined,
            }
          : await prepareWebReferenceForChat({
              messages: processedMessages,
              chatMode,
              language,
              signal: request.signal,
              dataStream,
              nextProgressOrder: () => progressCounter++,

              /* Only a project chat (the quota-gated path) may make the web pod fetch. */
              rateLimitKey: projectId,

              /*
               * Plafond PARTAGÉ entre les replicas du pod web : sans lui, « 12
               * lectures par 10 minutes » vaut 12 × nombre de pods. `null` quand
               * REDIS_URL est absent → compteur par pod, jamais illimité.
               */
              rateLimitRedis: webReferenceRedis,
            });

        const agentMemory = explicitRun
          ? undefined
          : await retrieveMemoryForAgentContext(request, { messages: processedMessages, projectId });

        if (agentMemory?.memories.length) {
          dataStream.writeMessageAnnotation(agentMemoryAnnotation(agentMemory.memories) as ContextAnnotation);
        }

        /*
         * Project Skills → agent context. Enabled skills (managed in the IDE
         * "Skills" panel) are injected into the system prompt so toggling a skill
         * actually changes agent behaviour. Fails open to "no skills".
         */
        /*
         * RPL-SK-001.2 — pass the latest user message so installed skills are
         * disclosed progressively: L1 (name+description) always, L2 (full body)
         * only for skills relevant to this request.
         */
        const latestUserMessageForSkills = processedMessages.filter((message) => message.role === 'user').slice(-1)[0];

        const skillUserPrompt = latestUserMessageForSkills
          ? extractPropertiesFromMessage(latestUserMessageForSkills).content
          : undefined;

        const projectSkills = await retrieveSkillsForAgentContext(request, { projectId, userPrompt: skillUserPrompt });

        /*
         * L'UTILISATEUR A-T-IL DIT NON AUX FICHIERS ? Calculé UNE fois, sur la
         * demande d'origine — jamais sur une relance ajoutée ensuite à
         * `processedMessages`. Mesuré le 2026-09-28 en production : « n'écris
         * AUCUN fichier […] attends ma validation », le modèle obéit, et la
         * relance d'annonce écrivait quand même onze fichiers refusés.
         */
        const fichiersRefuses = refusExpliciteDeFichiers(skillUserPrompt);

        /*
         * LA BARRIÈRE À L'EXÉCUTION. Le refus change le prompt et la relance ; il
         * doit aussi changer ce qui S'EXÉCUTE. Un modèle ne garantit rien — mesuré
         * le 2026-09-30, des sous-agents ont écrit malgré « N'écris aucun
         * fichier ». Le navigateur, qui exécute les actions, reçoit donc la
         * consigne sous forme de donnée, et refuse toute action de ce tour
         * (`useMessageParser`, `ecritureAutorisee`). Émise AVANT toute génération :
         * elle doit précéder la première action.
         */
        if (fichiersRefuses) {
          dataStream.writeMessageAnnotation({ type: 'consigneSansFichier' });
        }

        /*
         * RPL-SK-001.2 — surface the progressive-disclosure trace as an annotation
         * so the lazy loading (L1 for all installed skills, L2 only for triggered
         * ones) is observable per turn, not just claimed.
         */
        if (projectSkills?.disclosureTrace.length) {
          dataStream.writeMessageAnnotation({
            type: 'skillDisclosure',
            triggered: projectSkills.triggeredSkills,
            trace: projectSkills.disclosureTrace.map((entry) => ({
              seq: entry.seq,
              level: entry.level,
              skill: entry.skill,
              bytes: entry.bytes,
            })),
          } as unknown as ContextAnnotation);
        }

        /*
         * Project rules → agent context (AGENTS.md / .cursorrules / .cursor/rules).
         * Read straight from the project files the request carries and injected as
         * BINDING system-prompt instructions, matching Cursor/Replit. Emit an
         * annotation so the UI can show which rules files steered the response.
         */
        const projectRules = retrieveProjectRulesContext(files as FileMap | undefined);

        if (projectRules?.files.length) {
          dataStream.writeMessageAnnotation({
            type: 'agentRules',
            files: projectRules.files.map((rule) => rule.path),
          } satisfies ContextAnnotation);
        }

        /*
         * Connector-need detection: scan the latest user message and emit a
         * connection_request data part for any provider that is referenced
         * but not yet linked to this project. The chat renderer turns the
         * data part into an inline Connect card so the builder can
         * authorize without leaving the conversation. The detection is
         * additive — the agent continues regardless; if it tries to call
         * the provider through @e-code/sdk before the connection is in
         * place, the sidecar returns CONNECTOR_LINK_MISSING and the next
         * turn surfaces another request.
         */
        await emitConnectorConnectionRequests({
          dataStream,
          language,
          processedMessages,
          projectId,
          request,
        });

        /*
         * Composer power controls → parallel-agent cap. Lite=1 (single lane, no
         * orchestration), Economy=3, Power=5 (+1 for High-power). This is what
         * makes the Lite/Economy/Power selector VISIBLY change how many specialist
         * agents run, instead of every request silently fanning out all 5.
         */
        /*
         * Enforce Turbo / high-power gating on BEHAVIOUR: an ineligible (free)
         * plan can't fan out the full Turbo roster nor add the high-power lane —
         * strip those modes so the org gets (and is billed for) only what its plan
         * allows. Fail-open: premiumModesEligible defaults true on any ambiguity.
         */
        const effectivePower = agentPower
          ? premiumModesEligible
            ? agentPower
            : { ...agentPower, turboMode: false, highPowerModel: false }
          : undefined;

        if (agentPower && !premiumModesEligible && (agentPower.turboMode || agentPower.highPowerModel)) {
          logger.info(JSON.stringify({ event: 'chat.premiumModes.gated', projectId }));
          dataStream.writeMessageAnnotation({
            type: 'agentModesGated',
            reason: AGENT_MODES_GATED_PLAN_REASON,
            gated: ['turboMode', 'highPowerModel'].filter((mode) => (agentPower as Record<string, unknown>)[mode]),
          } as unknown as ContextAnnotation);
        }

        const parallelAgents = effectivePower
          ? effectivePower.turboMode
            ? /* Turbo: fan out the full roster for the fastest wall-clock (more lanes
               * finishing concurrently), at the higher cost the control advertises. */
              parallelAgentsForBuildTier('max', effectivePower.highPowerModel)
            : parallelAgentsForBuildTier(effectivePower.buildTier, effectivePower.highPowerModel)
          : undefined;

        /*
         * Decide up-front whether this request will orchestrate so we only pay for
         * the (LLM) planner when it matters. Plan mode forces orchestration even
         * for short prompts.
         */
        const willOrchestrate =
          !explicitRun &&
          shouldUseAgentOrchestration(processedMessages, chatMode, {
            planFirst: planFirstEnabled,
          });

        /*
         * Prompt-driven planner: ask the user's model to decompose the request
         * into specialist sub-tasks BEFORE the fan-out, so the roster is tailored
         * to THIS request (Replit-style) and the plan is shown to the user.
         * Fail-open — a null plan keeps the full roster.
         */
        let agentPlanTasks: Array<{ title: string; roleId: AgentRoleId }> | undefined;
        let selectedRoleIds: AgentRoleId[] | undefined;

        if (willOrchestrate) {
          if (planApproved && approvedPlanTasks?.length) {
            /*
             * Plan-approval step 2: the user already approved this decomposition,
             * so execute it directly instead of re-planning (saves a model call
             * and honours exactly what the user reviewed).
             */
            agentPlanTasks = approvedPlanTasks;
            selectedRoleIds = [...new Set(approvedPlanTasks.map((task) => task.roleId))];
          } else {
            const plan = await createAgentPlan({
              routing: agentTargetLine
                ? {
                    primary: { provider: boltProviderName(agentTargetLine.provider), model: agentTargetLine.model },
                    fallback: null,
                  }
                : undefined,
              messages: messagesForAgents,
              env: context.cloudflare?.env,
              apiKeys,
              providerSettings,
              abortSignal: request.signal,
              maxRoles: parallelAgents,
              language,
            });

            if (plan) {
              agentPlanTasks = plan.tasks;
              selectedRoleIds = plan.roleIds;
            }
          }
        }

        let orchestrationPlan = explicitRun
          ? { enabled: false, mode: 'single-model-lanes' as const, reason: copy.boundedExplicitRun, roles: [] }
          : buildAgentOrchestrationPlan({
              messages: processedMessages,
              chatMode,
              subagentsAvailable: areParallelSubagentsAvailable(
                context.cloudflare?.env as unknown as Record<string, string | undefined> | undefined,
              ),
              parallelAgents,
              planFirst: planFirstEnabled,
              selectedRoleIds,
            });

        /*
         * PLAN-APPROVAL GATE (Plan mode, step 1): when the user turned on "Plan"
         * and this is the FIRST pass (not yet approved), propose the plan and STOP
         * before any code generation, so they can review + approve — the
         * Cursor/Replit "plan first" experience. The approval turn re-submits with
         * planApproved=true (handled above) and executes. Only gates when we
         * actually produced a plan; otherwise fall through to normal generation.
         *
         * Safe early return: stop the
         * recovery timer, write the finish parts (AI-SDK stream contract), and
         * close the per-request MCPService so nothing leaks. No memory persist /
         * usage recording here (the executing turn handles those).
         */
        if (planFirstEnabled && !planApproved && agentPlanTasks?.length) {
          dataStream.writeMessageAnnotation({
            type: 'agentPlan',
            planned: true,
            needsApproval: true,
            tasks: agentPlanTasks,
          } satisfies ContextAnnotation);

          dataStream.writeData({
            type: 'progress',
            label: API_CHAT_PROGRESS_LABELS.response,
            status: 'complete',
            order: progressCounter++,
            message: copy.planReady,
          } satisfies ProgressAnnotation);

          const planUsage = { completionTokens: 0, promptTokens: 0 };
          dataStream.write(
            formatDataStreamPart('finish_step', { finishReason: 'stop', usage: planUsage, isContinued: false }),
          );
          dataStream.write(formatDataStreamPart('finish_message', { finishReason: 'stop', usage: planUsage }));

          await mcpService.close().catch((closeError) => {
            logger.warn(
              `failed to close MCP clients on plan-approval gate: ${
                closeError instanceof Error ? closeError.message : closeError
              }`,
            );
          });

          return;
        }

        /*
         * Surface the decomposition to the UI BEFORE the lanes start so the user
         * sees what the agent decided to do (the visible plan).
         */
        if (orchestrationPlan.enabled && agentPlanTasks?.length) {
          dataStream.writeMessageAnnotation({
            type: 'agentPlan',
            planned: true,
            tasks: agentPlanTasks,
          } satisfies ContextAnnotation);
        }

        /*
         * Seed the orchestration context with the plan so the integrating model
         * (and the single-model-lanes fallback) follows the decomposition. The
         * lane-execution results are appended to this below.
         */
        let agentOrchestrationContext: string | undefined =
          orchestrationPlan.enabled && agentPlanTasks?.length ? createAgentPlanContext(agentPlanTasks) : undefined;

        /*
         * The provider/model the user picked in the composer. Threaded into both
         * the streaming and aggregate sub-agent executors so every specialist lane
         * AND the consensus run on the SAME model the user selected, instead of
         * silently falling back to the gateway's first-configured provider default
         * (e.g. gpt-4.1). The data is the same extractPropertiesFromMessage call
         * used for usage accounting below.
         */
        const lastUserMessageForOrchestration = processedMessages
          .filter((message) => message.role === 'user')
          .slice(-1)[0];

        const { provider: orchestrationProvider, model: orchestrationModel } = lastUserMessageForOrchestration
          ? extractPropertiesFromMessage(lastUserMessageForOrchestration)
          : { provider: undefined, model: undefined };

        if (orchestrationPlan.enabled) {
          if (orchestrationPlan.mode === 'parallel-subagents') {
            dataStream.writeData({
              type: 'progress',
              label: API_CHAT_PROGRESS_LABELS.orchestration,
              status: 'in-progress',
              order: progressCounter++,
              message: copy.executingSpecialistLanes,
            } satisfies ProgressAnnotation);

            try {
              let execution;

              try {
                /*
                 * Stream each specialist lane token-by-token so the IDE renders the
                 * parallel sub-agents live (Replit-style). The authoritative
                 * aggregate is still emitted as the single agentExecution annotation
                 * at the end.
                 */
                execution = await executeAgentOrchestrationStream({
                  env: context.cloudflare?.env as unknown as Record<string, string | undefined> | undefined,
                  plan: orchestrationPlan,
                  messages: messagesForAgents,
                  provider: orchestrationProvider,
                  model: orchestrationModel,

                  /*
                   * Per-tenant rate-limit bucket (projectId is the best tenant key
                   * available here) so one project can't exhaust the global limit.
                   */
                  rateLimitKey: projectId,

                  /*
                   * Persist this run against the project so the multi-agent consensus
                   * panel (which scopes by AgentRun.projectId) can actually find it —
                   * without this every run is saved project-less and the panel is empty.
                   */
                  projectId,

                  /*
                   * Cancelling the chat must abort the upstream agent-run stream so
                   * the org isn't billed for lanes nobody is watching.
                   */
                  signal: request.signal,
                  onEvent: (event) => {
                    if (event.type === 'lane-start') {
                      dataStream.writeMessageAnnotation({
                        type: 'agentLaneStream',
                        kind: 'start',
                        roleId: event.roleId,
                        title: localizeApiChatRoleTitle(language, event.roleId, event.title),
                      } satisfies ContextAnnotation);
                    } else if (event.type === 'lane-delta') {
                      dataStream.writeMessageAnnotation({
                        type: 'agentLaneStream',
                        kind: 'delta',
                        roleId: event.roleId,
                        text: event.content,
                      } satisfies ContextAnnotation);
                    } else if (event.type === 'lane-done') {
                      dataStream.writeMessageAnnotation({
                        type: 'agentLaneStream',
                        kind: 'done',
                        roleId: event.roleId,
                        status: event.result.status,
                        summary: localizeApiChatAgentResultSummary(language, event.result.status, event.result.summary),
                        ...(event.result.outputState ? { outputState: event.result.outputState } : {}),
                        ...(event.result.emittedFiles ? { emittedFiles: event.result.emittedFiles } : {}),
                        verificationState: 'not_observed',
                      } satisfies ContextAnnotation);
                    }
                  },
                });
              } catch (streamError) {
                logger.warn(
                  streamError instanceof AgentExecutorError
                    ? `${streamError.message} Falling back to aggregate sub-agent execution.`
                    : 'Streaming sub-agent executor failed. Falling back to aggregate sub-agent execution.',
                );
                execution = await executeAgentOrchestration({
                  env: context.cloudflare?.env as unknown as Record<string, string | undefined> | undefined,
                  plan: orchestrationPlan,
                  messages: messagesForAgents,
                  provider: orchestrationProvider,
                  model: orchestrationModel,
                  rateLimitKey: projectId,

                  /*
                   * Same as the streaming path: persist against the project so the
                   * consensus panel finds this run. The streaming attempt fell back
                   * here, so omitting projectId would silently save the run
                   * project-less and leave the panel empty on the slow path.
                   */
                  projectId,
                  signal: request.signal,
                });
              }

              agentOrchestrationContext = [agentOrchestrationContext, createAgentExecutionContext(execution)]
                .filter(Boolean)
                .join('\n');

              const executionAnnotation = buildAgentExecutionAnnotation(execution);

              const localizedExecutionAnnotation = {
                ...executionAnnotation,
                results: executionAnnotation.results.map((result) => ({
                  ...result,
                  summary: localizeApiChatAgentResultSummary(language, result.status, result.summary),
                })),
                consensus: executionAnnotation.consensus
                  ? {
                      ...executionAnnotation.consensus,
                      conflicts: executionAnnotation.consensus.conflicts.map((conflict) => ({
                        ...conflict,
                        description: localizeApiChatConflictDescription(language, conflict),
                      })),
                    }
                  : undefined,
              } satisfies ContextAnnotation;

              dataStream.writeMessageAnnotation(localizedExecutionAnnotation as unknown as JSONValue);
            } catch (error) {
              const diagnostic =
                error instanceof AgentExecutorError
                  ? `${error.message} ${ORCHESTRATION_FALLBACK_SUFFIX}`
                  : ORCHESTRATION_FALLBACK_DIAGNOSTIC;
              logger.warn(diagnostic);
              orchestrationPlan = {
                ...orchestrationPlan,
                mode: 'single-model-lanes',
                reason: diagnostic,
              };
            }
          }

          const localizedOrchestrationRoles = orchestrationPlan.roles.map((role) =>
            localizeApiChatRole(language, role),
          );

          dataStream.writeMessageAnnotation({
            type: 'agentOrchestration',
            mode: orchestrationPlan.mode,
            reason: localizeApiChatOrchestrationReason(language, orchestrationPlan.reason),
            roles: localizedOrchestrationRoles.map((role) => ({
              id: role.id,
              title: role.title,
              responsibility: role.responsibility,
            })),
          } satisfies ContextAnnotation);

          dataStream.writeData({
            type: 'progress',
            label: API_CHAT_PROGRESS_LABELS.orchestration,
            status: 'complete',
            order: progressCounter++,
            message: formatApiChatCopy(language, 'plannedAgentLanes', {
              roles: localizedOrchestrationRoles.map((role) => role.title).join(', '),
            }),
          } satisfies ProgressAnnotation);
        }

        if (processedMessages.length > RECENT_HISTORY_MESSAGES) {
          /*
           * Pass the WINDOW SIZE (keep last N), not an absolute index — the
           * consumer slices its own (filtered) array from the end.
           */
          messageSliceId = RECENT_HISTORY_MESSAGES;
        }

        /*
         * Écrit les progressions du bloc d'optimisation de contexte ET retient
         * lesquelles restent ouvertes, pour que le chemin d'échec puisse les
         * solder sans connaître leurs noms. Voir `progression-a-solder.ts`.
         */
        const progressionDuContexte = creerSuiviDeProgression((annotation) => dataStream.writeData(annotation));

        if (!explicitRun && filePaths.length > 0 && contextOptimization) {
          try {
            /*
             * A1 (Wave A): only summarise when the history is actually large
             * enough that the recent-message window can't carry it losslessly.
             * Below the threshold the last RECENT_HISTORY_MESSAGES are still sent
             * in full, so the summary is redundant — skipping it drops one LLM
             * call/turn with zero information loss. When skipped, `summary` stays
             * undefined and the main call simply omits the (already conditional)
             * CHAT SUMMARY block.
             */
            const estimatedHistoryTokens = estimateMessagesTokens(processedMessages);

            const needsSummary = shouldGenerateSummary({
              messageCount: processedMessages.length,
              recentWindow: RECENT_HISTORY_MESSAGES,
              estimatedTokens: estimatedHistoryTokens,
            });

            if (needsSummary) {
              /*
               * Cache-max Rév.5: FREEZE the summary on the anchored-window palier. The
               * summary covers the messages the anchored window DROPS; within a palier
               * that dropped prefix is byte-stable, so reuse the previous summary and
               * skip the LLM call — regenerate ONLY when the window jumps a step (or an
               * older message is edited). Keyed on the dropped prefix so an edit still
               * invalidates. In-process memo: a cold pod just recomputes (no regression).
               * The summary is carried in the trailing ephemeral message, so this never
               * affects the cacheable prefix — it only saves one LLM call per turn.
               */
              const summaryDrop = anchoredHistoryDrop(
                processedMessages.length,
                RECENT_HISTORY_MESSAGES,
                HISTORY_WINDOW_STEP,
              );
              const summaryKey = computeSummaryCacheKey({
                droppedMessages: processedMessages.slice(0, summaryDrop),
              });

              const memoizedSummary = conversationId ? getMemoizedSummary(conversationId, summaryKey) : undefined;

              if (memoizedSummary !== undefined) {
                // INFO (not debug): prod drops debug logs, so this reuse must be INFO to be countable.
                logger.info(
                  JSON.stringify({
                    event: 'chat.summary.reused',
                    projectId,
                    reason: SUMMARY_REUSE_SAME_WINDOW_REASON,
                  }),
                );
                summary = memoizedSummary;
              } else {
                logger.debug('Generating Chat Summary');
                progressionDuContexte.ecrire({
                  type: 'progress',
                  label: API_CHAT_PROGRESS_LABELS.summary,
                  status: 'in-progress',
                  order: progressCounter++,
                  message: copy.analysingRequest,
                } satisfies ProgressAnnotation);

                summary = await createSummary({
                  routing: agentTargetLine
                    ? {
                        primary: { provider: boltProviderName(agentTargetLine.provider), model: agentTargetLine.model },
                        fallback: null,
                      }
                    : undefined,
                  messages: [...processedMessages],
                  env: context.cloudflare?.env,
                  apiKeys,
                  providerSettings,
                  promptId,
                  contextOptimization,
                  abortSignal: request.signal,
                  onFinish(resp) {
                    if (resp.usage) {
                      logger.debug('createSummary token usage', JSON.stringify(resp.usage));
                      cumulativeUsage.completionTokens += resp.usage.completionTokens || 0;
                      cumulativeUsage.promptTokens += resp.usage.promptTokens || 0;
                      cumulativeUsage.totalTokens += resp.usage.totalTokens || 0;
                    }
                  },
                });

                if (conversationId) {
                  setMemoizedSummary(conversationId, summaryKey, summary);
                }

                progressionDuContexte.ecrire({
                  type: 'progress',
                  label: API_CHAT_PROGRESS_LABELS.summary,
                  status: 'complete',
                  order: progressCounter++,
                  message: copy.analysisComplete,
                } satisfies ProgressAnnotation);
              }

              dataStream.writeMessageAnnotation({
                type: 'chatSummary',
                summary,
                chatId: processedMessages.slice(-1)?.[0]?.id,
              } as ContextAnnotation);
            } else {
              /*
               * INFO (not debug): prod drops debug/trace logs (see app/utils/logger.ts),
               * so this skip decision must be INFO to be countable in prod logs. Emitted
               * as a structured event so the saved createSummary LLM call is greppable.
               */
              logger.info(
                JSON.stringify({
                  event: 'chat.summary.skipped',
                  projectId,
                  reason: SUMMARY_SKIP_RECENT_WINDOW_REASON,
                  messages: processedMessages.length,
                  estimatedHistoryTokens,
                }),
              );
            }

            logger.debug('Updating Context Buffer');
            progressionDuContexte.ecrire({
              type: 'progress',
              label: API_CHAT_PROGRESS_LABELS.context,
              status: 'in-progress',
              order: progressCounter++,
              message: copy.determiningFilesToRead,
            } satisfies ProgressAnnotation);

            /*
             * A1 (Wave A): memoise the context-selection LLM call per conversation.
             * When the selection INPUTS (sorted file paths + the message history +
             * the summary) are byte-for-byte identical to the previous turn, reuse
             * the previously-selected FileMap and skip the round-trip entirely — the
             * main call still receives the exact same files. Any change → recompute.
             * The memo is in-process, so a cold pod just recomputes (no regression).
             */
            const selectionKey = computeSelectionCacheKey({
              filePaths,
              messages: processedMessages,
              summary,
            });

            const memoizedSelection = conversationId ? getMemoizedSelection(conversationId, selectionKey) : undefined;

            if (memoizedSelection) {
              // INFO (not debug): prod drops debug logs, so this reuse must be INFO to be countable.
              logger.info(
                JSON.stringify({
                  event: 'chat.contextSelection.reused',
                  projectId,
                  reason: CONTEXT_SELECTION_REUSE_REASON,
                }),
              );
              filteredFiles = memoizedSelection;
            } else {
              filteredFiles = await selectContext({
                routing: agentTargetLine
                  ? {
                      primary: { provider: boltProviderName(agentTargetLine.provider), model: agentTargetLine.model },
                      fallback: null,
                    }
                  : undefined,
                messages: [...processedMessages],
                env: context.cloudflare?.env,
                apiKeys,
                files,
                providerSettings,
                promptId,
                contextOptimization,
                summary: summary ?? '',
                abortSignal: request.signal,
                onFinish(resp) {
                  if (resp.usage) {
                    logger.debug('selectContext token usage', JSON.stringify(resp.usage));
                    cumulativeUsage.completionTokens += resp.usage.completionTokens || 0;
                    cumulativeUsage.promptTokens += resp.usage.promptTokens || 0;
                    cumulativeUsage.totalTokens += resp.usage.totalTokens || 0;
                  }
                },
              });

              if (conversationId && filteredFiles) {
                setMemoizedSelection(conversationId, selectionKey, filteredFiles);
              }
            }

            if (filteredFiles) {
              logger.debug(`files in context : ${JSON.stringify(Object.keys(filteredFiles))}`);
            }

            dataStream.writeMessageAnnotation({
              type: 'codeContext',
              files: Object.keys(filteredFiles).map((key) => {
                let path = key;

                if (path.startsWith(WORK_DIR)) {
                  path = path.replace(WORK_DIR, '');
                }

                return path;
              }),
            } as ContextAnnotation);

            progressionDuContexte.ecrire({
              type: 'progress',
              label: API_CHAT_PROGRESS_LABELS.context,
              status: 'complete',
              order: progressCounter++,
              message: copy.codeFilesSelected,
            } satisfies ProgressAnnotation);
          } catch (contextError) {
            logger.warn('Context optimization failed; continuing without selected context', contextError);
            filteredFiles = undefined;
            summary = undefined;

            /*
             * SOLDER TOUTES LES ÉTAPES OUVERTES, PAS SEULEMENT LA DERNIÈRE.
             *
             * Ce `catch` n'écrivait qu'une annotation terminale, pour `context`.
             * Le bloc en ouvre pourtant DEUX : un rejet de `createSummary` — un
             * 429 du fournisseur, un dépassement de fenêtre (soit précisément
             * la situation qui déclenche le résumé), un abandon client —
             * sautait par-dessus le `complete` de `summary`, qui restait vivant
             * côté client alors que la génération se terminait ensuite
             * parfaitement : l'anneau qui tourne et « Analysing request · 66 % »
             * sous une réponse complète.
             *
             * On solde par le suivi plutôt que par étiquette nommée : toute
             * étape ajoutée dans ce bloc demain sera couverte sans que
             * personne ait à y penser.
             */
            progressionDuContexte.solderRestantes((etiquette) => ({
              type: 'progress',
              label: etiquette,
              status: 'complete',
              order: progressCounter++,
              message: copy.contextOptimizationSkipped,
            }));
          }
        }

        const options: StreamingOptions = {
          supabaseConnection: supabase,
          toolChoice: 'auto',

          /*
           * RP-WEB-03 — `fetch_web_page`, server-executed, behind
           * ECODE_WEB_FETCH_TOOL_ENABLED and only on a project (rate-limit
           * tenant). Empty object when off: the request shape is unchanged.
           */
          tools: explicitRun
            ? {}
            : {
                ...mcpService.toolsWithoutExecute,
                ...webFetchToolSet({
                  env: context.cloudflare?.env as unknown as Record<string, string | undefined> | undefined,
                  rateLimitKey: projectId,

                  /* Même client, donc même clé : l'outil et la référence automatique partagent un seul plafond. */
                  redis: webReferenceRedis,
                  language,
                  signal: request.signal,
                }),
              },
          maxSteps: explicitRun ? 1 : resolvedMaxSteps,
          onStepFinish: ({ toolCalls }) => {
            // add tool call annotations for frontend processing
            toolCalls.forEach((toolCall) => {
              mcpService.processToolCall(toolCall, dataStream);
            });
          },
          onFinish: async ({ text: content, finishReason, usage, ...rest }) => {
            jalonOnFinish('entree', { finishReason, caracteres: (content ?? '').length });
            logger.debug('usage', JSON.stringify(usage));

            if (usage) {
              cumulativeUsage.completionTokens += usage.completionTokens || 0;
              cumulativeUsage.promptTokens += usage.promptTokens || 0;
              cumulativeUsage.totalTokens += usage.totalTokens || 0;
            }

            accumulateCacheUsage(cumulativeUsage, (rest as Record<string, unknown>).providerMetadata);

            /*
             * DIAG (cache): dump the SHAPE of the per-segment usage + providerMetadata
             * (numeric fields + keys only, never content/PII) so we can see, live, the
             * exact native cache-token fields each provider returns — and disambiguate
             * "provider isn't caching" from "SDK doesn't surface the cache metadata".
             * Safe/read-only; never throws out of onFinish.
             */
            try {
              const pm = (rest as Record<string, unknown>).providerMetadata;
              const shape: Record<string, unknown> = {};

              if (pm && typeof pm === 'object') {
                for (const [k, v] of Object.entries(pm as Record<string, unknown>)) {
                  if (v && typeof v === 'object') {
                    const nums: Record<string, number> = {};

                    for (const [nk, nv] of Object.entries(v as Record<string, unknown>)) {
                      if (typeof nv === 'number') {
                        nums[nk] = nv;
                      }
                    }
                    shape[k] = { keys: Object.keys(v as Record<string, unknown>), nums };
                  }
                }
              }

              logger.info(
                JSON.stringify({
                  event: 'cache.metadata.shape',
                  projectId,
                  usageKeys: usage ? Object.keys(usage as Record<string, unknown>) : [],
                  usagePrompt: usage?.promptTokens ?? null,
                  providerMetadataKeys: pm && typeof pm === 'object' ? Object.keys(pm as Record<string, unknown>) : [],
                  shape,
                }),
              );
            } catch {
              // diagnostics must never break the stream
            }

            // Count emitted protocol across segment boundaries, not applied workspace writes.
            contenuDuTour += content ?? '';
            fichiersEmis = compterActionsDeFichier(contenuDuTour);

            const terminal = {
              ...createStreamTerminal({
                finishReason,
                content: contenuDuTour,
                modeConstruction: chatMode === 'build',
                fichiersRefuses,
                segments: continuationSegments + 1,
                fileActions: fichiersEmis,
                messageId: identifiantDuMessageDeReponse,
              }),
              contentSha256: empreinteReponse(contenuDuTour),
            };
            const reportTerminal = async (failure?: 'continuation-error') => {
              if (terminalReported) {
                return;
              }

              terminalReported = true;

              const verdict = failure ? { ...terminal, status: 'error' as const, reason: failure } : terminal;
              terminalFinishReason = verdict.finishReason;
              await persisterLaReponseDuServeur(verdict);
              logger.info(
                JSON.stringify({
                  event: 'chat.stream.terminal',
                  ...verdict,
                  lastChunkAgeMs: chronoFlux.chunks
                    ? Date.now() - chronoFlux.debut - chronoFlux.dernierChunkA
                    : undefined,
                }),
              );

              try {
                dataStream.writeMessageAnnotation(verdict);
              } catch {
                // A disconnected consumer cannot receive a receipt; the safe terminal log remains available.
              }
            };

            /*
             * A build that ends without EVER emitting a `<boltAction type="file">`
             * produced no app — typically a weak model (gpt-3.5) that narrated the
             * plan in prose. Rather than a silent "Response Generated" + a preview
             * stuck PENDING, surface a clear, actionable message. Build mode only
             * (discuss mode legitimately writes no files). Best-effort — never
             * throws out of onFinish.
             */
            const warnIfNoFilesGenerated = () => {
              // Un refus explicite de l'utilisateur n'est pas une génération ratée.
              if (chatMode !== 'build' || fichiersEmis > 0 || fichiersRefuses) {
                return;
              }

              try {
                dataStream.writeData({
                  type: 'progress',
                  label: API_CHAT_PROGRESS_LABELS.response,
                  status: 'complete',
                  order: progressCounter++,
                  message: copy.noFilesGenerated,
                } satisfies ProgressAnnotation);

                /*
                 * ⚠️ CE JOURNAL ACCUSAIT LE MODELE — « model likely too weak » — et
                 * cette phrase a oriente CINQ JOURS d'enquete vers une cause fausse.
                 * Mesure du 2026-09-10 : le meme `gpt-4.1`, appele depuis ce pod
                 * avec la consigne systeme de production, ecrit VINGT fichiers en
                 * direct et QUINZE en passant par la plateforme.
                 *
                 * Le tour ne s'arrete pas par faiblesse : il s'arrete ENTRE le
                 * preambule et l'implementation, apres avoir annonce l'artefact.
                 */
                logger.warn(
                  `[chat] build turn ended with no file action — stopped between preamble and implementation; ` +
                    `projectId=${projectId ?? 'n/a'} finishReason=${finishReason} segments=${continuationSegments}`,
                );
              } catch (error) {
                logger.warn(`failed to write no-files annotation: ${error instanceof Error ? error.message : error}`);
              }
            };

            /*
             * Record token usage to the structured log + api-side ledger/quota.
             * Must run on EVERY terminal exit — including the two 'length'
             * terminal branches below (max-segments / empty-content). Earlier
             * this only fired on the non-'length' path, so tokens burned on a
             * capped or empty generation were never billed (quota leak).
             */
            const flushUsage = async (terminalFinishReason: string) => {
              if (tourDejaFacture) {
                return;
              }

              tourDejaFacture = true;

              /*
               * La réponse complète est écrite ICI, au point de sortie commun à
               * toutes les fins de tour, avant la facturation. Mesuré le
               * 2026-09-30 : client coupé en plein flux, le serveur finissait le
               * tour (19 932 caractères) et la base n'en gardait que 1 080.
               */
              await persisterLaReponseDuServeur();

              const lastUserMessageForUsage = processedMessages.filter((x) => x.role === 'user').slice(-1)[0];

              /*
               * AGM: when mode routing decided the model, report THAT (the model
               * actually called — captured via onModelDecision) instead of the
               * client's message tags.
               */
              const tagged = lastUserMessageForUsage
                ? extractPropertiesFromMessage(lastUserMessageForUsage)
                : { provider: 'unknown', model: 'unknown' };

              const completionProvider = agentTargetLine
                ? (routedTurnProvider ?? boltProviderName(agentTargetLine.provider))
                : tagged.provider;

              const completionModel = agentTargetLine ? (routedTurnModel ?? agentTargetLine.model) : tagged.model;

              /*
               * CE QUI EST FACTURÉ : les métadonnées, ou le relevé du fil.
               *
               * La décision vit dans `arbitrerCacheAnthropic`, épinglée par son spec —
               * elle décide de ce qui apparaît sur la facture d'un client, et elle
               * n'était tenue par aucun test tant qu'elle était en ligne ici.
               *
               * Règle : les métadonnées gagnent dès qu'elles ont parlé ; le relevé du
               * fil ne sert que si elles se sont tues, et il REMPLACE, jamais n'ajoute.
               *
               * ⚠️ Le relevé du fil ne doit PAS disparaître avec la montée à `1.2.12`.
               * Mesuré le 2026-09-10 : `0.0.39` ne rapportait rien (`providerMetadata`
               * = 0 occurrence dans son bundle), `1.2.12` rapporte (16). Le fil reste
               * le repli quand les métadonnées sont muettes — le retirer casserait ce
               * qu'il protège, et rien ne l'annoncerait.
               */
              const anthropicWireCache = anthropicCacheStore.getStore();
              const totauxDeCache = arbitrerCacheAnthropic(cumulativeUsage, anthropicWireCache);

              cumulativeUsage.cachedPromptTokens = totauxDeCache.cachedPromptTokens;
              cumulativeUsage.cacheWriteTokens = totauxDeCache.cacheWriteTokens;

              logger.info(
                JSON.stringify({
                  event: 'chat.completion.usage',
                  projectId,
                  chatMode,
                  finishReason: terminalFinishReason,
                  provider: completionProvider,
                  model: completionModel,
                  promptTokens: cumulativeUsage.promptTokens,
                  completionTokens: cumulativeUsage.completionTokens,
                  totalTokens: cumulativeUsage.totalTokens,
                  cachedPromptTokens: cumulativeUsage.cachedPromptTokens,
                  cacheWriteTokens: cumulativeUsage.cacheWriteTokens,
                  timestamp: new Date().toISOString(),
                }),
              );

              /*
               * RP-CKPT-02 — le coût facturé par le registre remonte dans
               * l'annotation `usage` du message (« Agent usage $3.21 »), avec
               * la durée du tour : c'est ce que Replit montre sous chaque
               * réponse, et ce que la sonde d'Avi ne voyait nulle part.
               */
              let factureDuTour: Awaited<ReturnType<typeof recordChatUsage>>;

              if (projectId) {
                /*
                 * Fire-and-log: a billing/quota write failure must never break the
                 * data stream or abort the rest of onFinish (cleanup still runs).
                 */
                try {
                  factureDuTour = await recordTurnUsage({
                    projectId,
                    provider: completionProvider,
                    model: completionModel,

                    /*
                     * Floor to the estimate when the provider under-reports usage (xAI streams
                     * return promptTokens=0) so a real generation is never billed 0 input tokens.
                     */
                    inputTokens: cumulativeUsage.promptTokens || estimatedInputTokens,
                    outputTokens: cumulativeUsage.completionTokens,
                    finishReason: terminalFinishReason,
                    cookieHeader: request.headers.get('Cookie') ?? undefined,
                    source: 'remix-chat',
                    ...(agentRoute && agentTargetLine
                      ? {
                          agentRouting: {
                            mode: agentSelection.mode,
                            highEffort: agentSelection.highEffort,
                            escalated: agentEscalated,
                            turbo: agentSelection.turbo,

                            // Un tour servi par le repli est facturé sur la ligne de repli de la carte.
                            lineKey:
                              basculeVersRepli && agentRoute.fallback
                                ? agentRoute.fallback.lineKey
                                : agentTargetLine.lineKey,
                            source: 'chat',
                            ...(explicitPermit ? { explicitRunId: explicitPermit.runId } : {}),
                          },
                        }
                      : {}),
                  });
                } catch (error) {
                  logger.error(`failed to record chat usage: ${error instanceof Error ? error.message : error}`);
                }

                /*
                 * F18 — record the provider request outcome (latency + errored) for
                 * the admin p95/error-rate metrics. A clean terminal finish is a
                 * success unless the finishReason is itself an error. Fire-and-forget:
                 * recordProviderMetric never throws.
                 */
                void observeTurnEffect(
                  (effectDispatch) =>
                    recordProviderMetric({
                      effectDispatch,
                      projectId,
                      provider: completionProvider,
                      model: completionModel,
                      latencyMs: Date.now() - providerCallStartedAt,
                      errored: terminalFinishReason === 'error',
                      cookieHeader: request.headers.get('Cookie') ?? undefined,
                    }),
                  'provider-metric',
                );
              }

              try {
                dataStream.writeMessageAnnotation({
                  type: 'usage',
                  value: {
                    completionTokens: cumulativeUsage.completionTokens,
                    promptTokens: cumulativeUsage.promptTokens,
                    totalTokens: cumulativeUsage.totalTokens,
                    durationMs: Date.now() - chronoFlux.debut,
                    ...(typeof factureDuTour?.costCents === 'number' ? { costCents: factureDuTour.costCents } : {}),
                  },
                });
              } catch (error) {
                logger.warn(`failed to write usage annotation: ${error instanceof Error ? error.message : error}`);
              }
            };

            // Release this request's MCP clients without ever throwing out of onFinish.
            const safeCloseMcp = async () => {
              try {
                await mcpService.close();
              } catch (error) {
                logger.warn(`failed to close MCP clients: ${error instanceof Error ? error.message : error}`);
              }
            };

            /*
             * onFinish runs the terminal cleanup for the stream (usage flush,
             * memory persistence, MCP client release, and the 'length'
             * continuation). ANY uncaught throw here corrupts the data stream and
             * leaks the MCP stdio/HTTP clients + the recovery idle timer. Wrap the
             * whole body so a failure degrades gracefully: stop recovery, release
             * MCP best-effort, and surface a clean error progress annotation.
             */
            /*
             * UNE ANNONCE N'EST PAS UNE LIVRAISON.
             *
             * La continuation ne se declenchait que sur `finishReason === 'length'`.
             * Un tour qui s'arrete DE LUI-MEME apres avoir annonce son artefact
             * tombait dans la branche « termine » et etait compte comme une reussite
             * — les trois applications vides du 09-09 : 4 174, 4 379 et 4 587
             * caracteres, zero fichier, aucune balise fermante.
             */
            const suite = suiteDuTour(
              {
                finishReason,
                modeConstruction: chatMode === 'build',
                fichierEmis: fichiersEmis > 0,
                fichiersRefuses,
                segmentsConsommes: continuationSegments,
                segmentsMax: explicitPermit ? explicitPermit.maxCalls - 1 : MAX_RESPONSE_SEGMENTS,
                blocsOuverts: terminal.openActions > 0 || terminal.openArtifacts > 0,
              },
              CONTINUE_PROMPT,
            );

            /*
             * LA CAPACITÉ SE MESURE SUR LE RÉSULTAT, PAS SUR LA DISPONIBILITÉ.
             *
             * `aptitude-fournisseur.ts` portait ce critère depuis son écriture et
             * n'était importé QUE par son propre spec — vérifié avec témoin positif
             * (`provider-fallback` l'est par cinq fichiers, dont celui-ci). Une règle
             * juste que rien n'appelle ne protège de rien : la plateforme continuait
             * de compter comme une réussite un fournisseur qui répond `200`, produit
             * du texte et n'écrit aucun fichier.
             *
             * Le constat se lit ici parce que c'est le seul point qui connaît les
             * trois faits en même temps : le mode du tour, le nombre de fichiers
             * accumulé sur TOUS les segments, et la façon dont le flux s'est terminé.
             *
             * La conséquence passe par la table de santé existante plutôt que par une
             * seconde marche de chaîne : `resolveRuntimeProvider` sait déjà écarter un
             * maillon et avancer au suivant, et il échoue déjà franchement quand aucun
             * ne convient. C'est aussi pourquoi `decisionDeChaine` du même module reste
             * NON câblé — il refait ce parcours, et deux marcheurs de chaîne qui
             * divergent au prochain refactor coûtent plus qu'ils ne rapportent.
             *
             * Le prix est assumé et il est nommé dans le module : UNE génération est
             * perdue pour établir l'inaptitude. En échange le tour SUIVANT part sur un
             * maillon capable au lieu de répéter le vide.
             */
            const constatDuTour: ConstatDeTour = {
              /*
               * Un tour sans fichier sur un REFUS explicite est la bonne réponse,
               * comme en mode discussion : il n'établit rien sur le fournisseur.
               */
              modeConstruction: chatMode === 'build' && !fichiersRefuses,
              fichiersEcrits: fichiersEmis,

              /*
               * `stop` et lui seul. Un flux coupé — abandon, plafond de jetons,
               * incident réseau — n'a pas eu l'occasion de finir et n'établit RIEN :
               * le confondre avec une inaptitude écarterait un fournisseur sain sur
               * un incident de transport.
               */
              termine: finishReason === 'stop',
            };

            /*
             * PORTÉE : CETTE REQUÊTE, JAMAIS LE POD. Décision du 2026-09-28 : un
             * tour sans fichier ne dit rien du fournisseur pour les autres
             * utilisateurs — mesuré ce jour-là, une simple demande de plan avait
             * écarté Anthropic 300 s pour tout le pod. Le constat reste JOURNALISÉ ;
             * sa seule conséquence est dans le tour lui-même (la relance, puis
             * l'échec franc au plafond), et sur le MÊME modèle.
             */
            if (fournisseurInapte(constatDuTour) && routedTurnProvider) {
              logger.error(
                JSON.stringify({
                  event: 'chat.fournisseur.sterile',
                  portee: 'requete',
                  projectId,
                  provider: routedTurnProvider,
                  model: routedTurnModel,
                  segments: continuationSegments,
                  caracteres: (content ?? '').length,
                }),
              );
            }

            try {
              if (suiviDeChaine.signal.aborted) {
                solderUsageConnu(suiviDeChaine.delaiDepasse() ? 'CHAIN_DEADLINE' : 'STREAM_ABORTED');
                await persisterLaReponseDuServeur();
                await safeCloseMcp();

                return;
              }

              if (finishReason !== 'length' && suite.action !== 'continuer') {
                if (suite.action === 'terminer-en-echec') {
                  /*
                   * Au plafond sans un seul fichier : echec FRANC. Une application
                   * vide presentee comme une reussite est le defaut que ce chemin
                   * existe pour supprimer.
                   */
                  logger.error(
                    `[chat] build turn exhausted its segments without a single file; projectId=${projectId ?? 'n/a'}`,
                  );
                }

                jalonOnFinish('avant-flushUsage');
                await flushUsage(finishReason);
                jalonOnFinish('apres-flushUsage');

                warnIfNoFilesGenerated();

                dataStream.writeData({
                  type: 'progress',
                  label: API_CHAT_PROGRESS_LABELS.response,
                  status: 'complete',
                  order: progressCounter++,
                  outcome: terminal.status,
                  message: terminal.status === 'complete' ? copy.responseGenerated : copy.responseInterrupted,
                } satisfies ProgressAnnotation);
                await new Promise((resolve) => setTimeout(resolve, 0));
                jalonOnFinish('avant-memoire');

                if (!explicitRun) {
                  await persistAgentMemoryCandidate(request, {
                    messages: processedMessages,
                    assistantText: content,
                    projectId,
                    ...(beforeEffect
                      ? { effectHeaders: (body: string) => effectHeadersForBody(body, 'agent-memory', 'agent-memory') }
                      : {}),
                  });
                }

                jalonOnFinish('apres-memoire');

                // Release this request's MCP clients (idempotent with the abort handler).
                await safeCloseMcp();
                jalonOnFinish('apres-mcp');

                await reportTerminal();
                reachedNormalTerminal = terminal.status === 'complete';

                return;
              }

              if (continuationSegments >= (explicitPermit ? explicitPermit.maxCalls - 1 : MAX_RESPONSE_SEGMENTS)) {
                /*
                 * Hard stop after MAX_RESPONSE_SEGMENTS continuations. End the
                 * stream cleanly with a truncation note rather than throwing (a
                 * throw here surfaces as a stream error to the client). Without
                 * this bound the 'length' continuation recursed forever.
                 */
                await flushUsage('length');
                warnIfNoFilesGenerated();
                dataStream.writeData({
                  type: 'progress',
                  label: API_CHAT_PROGRESS_LABELS.response,
                  status: 'complete',
                  order: progressCounter++,
                  outcome: terminal.status,
                  message: copy.responseTruncatedSegments,
                } satisfies ProgressAnnotation);
                await reportTerminal();

                await safeCloseMcp();

                return;
              }

              /*
               * A 'length' finish with no usable text (all budget consumed by
               * reasoning/tool tokens) would push an empty assistant turn followed
               * by CONTINUE_PROMPT — many providers error on empty assistant
               * content, and at best it loops producing empty segments until the
               * cap, burning quota for zero output. Treat it as a terminal response.
               */
              if (content.trim().length === 0) {
                await flushUsage('length');
                warnIfNoFilesGenerated();
                dataStream.writeData({
                  type: 'progress',
                  label: API_CHAT_PROGRESS_LABELS.response,
                  status: 'complete',
                  order: progressCounter++,
                  outcome: terminal.status,
                  message: copy.responseTruncatedNoContent,
                } satisfies ProgressAnnotation);
                await reportTerminal();

                await safeCloseMcp();

                return;
              }

              continuationSegments += 1;

              const switchesLeft =
                (explicitPermit ? explicitPermit.maxCalls - 1 : MAX_RESPONSE_SEGMENTS) - continuationSegments;

              logger.info(
                `Reached max token limit (${MAX_TOKENS}): Continuing message (${switchesLeft} segments left)`,
              );

              const lastUserMessage = processedMessages.filter((x) => x.role == 'user').slice(-1)[0];
              const { model, provider } = extractPropertiesFromMessage(lastUserMessage);

              /*
               * Prefer the CONCRETE model the first segment resolved to (Auto is
               * downgraded to a concrete id before the provider call). Reusing it
               * keeps the model stable across every continuation segment; falls
               * back to the message-prefix model for explicit (non-Auto) turns.
               */
              const continuationModel = routedTurnModel ?? model;
              const continuationProvider = routedTurnProvider ?? provider;
              processedMessages.push({ id: generateId(), role: 'assistant', content });
              processedMessages.push({
                id: generateId(),
                role: 'user',

                /*
                 * La relance vient de la DECISION. « Continue where you left off »
                 * ne dit pas au modele que ce qu'il a laisse etait une ANNONCE, et
                 * il annonce de nouveau : mesure du 2026-09-10 sur le preambule reel
                 * du cas fautif, relance nue -> 2 870 caracteres et ZERO fichier ;
                 * relance explicite -> 27 921 caracteres et TREIZE fichiers.
                 */
                content: `[Model: ${continuationModel}]\n\n[Provider: ${continuationProvider}]\n\n${
                  suite.action === 'continuer' ? suite.relance : CONTINUE_PROMPT
                }`,
              });

              /*
               * The continuation streamText() can throw (provider error, aborted
               * request, network). Unprotected, that exception escaped onFinish —
               * corrupting the stream and leaking the MCP clients + recovery timer.
               * On failure, stop recovery, release MCP, and emit a clean error note.
               */
              try {
                providerCallStartedAt = Date.now();
                suiviDeChaine.debut();

                const result = await streamText({
                  explicitRun,
                  messages: [...processedMessages],
                  forcedRoute: agentTargetLine
                    ? { provider: boltProviderName(agentTargetLine.provider), model: agentTargetLine.model }
                    : undefined,
                  repliDeCarte,
                  onBasculeFournisseur: declarerBascule,
                  onProviderHealthScope: (scope) => {
                    routedTurnHealthScope = scope;
                  },
                  env: context.cloudflare?.env,
                  options,
                  apiKeys,
                  files,
                  providerSettings,
                  promptId,
                  contextOptimization,
                  contextFiles: filteredFiles,
                  chatMode,
                  designScheme,
                  summary,
                  messageSliceId,
                  abortSignal: suiviDeChaine.signal,
                  agentOrchestrationPlan: orchestrationPlan,
                  agentOrchestrationContext,
                  agentMemoryContext: agentMemory?.context,
                  projectRulesContext: projectRules?.context,
                  skillsContext: projectSkills?.context,
                  webReferenceContext: webReferenceContextForContinuation,
                  chatId: conversationId,
                  identifiantDeMessageStable: identifiantDuMessageDeReponse,
                  onModelDecision: (decidedModel, decidedProvider) => {
                    routedTurnModel = decidedModel;
                    routedTurnProvider = decidedProvider;
                  },
                  onModelOutput: (receipt) => {
                    dataStream.writeMessageAnnotation({ type: 'modelOutput', ...receipt } satisfies ContextAnnotation);
                  },
                });

                // Le raisonnement part au client : `ai@4.3.16` ne l'envoie pas par défaut.
                result.mergeIntoDataStream(
                  { ...dataStream, merge: (source) => dataStream.merge(suiviDeChaine.bornerFlux(source)) },
                  { sendReasoning: true },
                );
              } catch (error) {
                if (error instanceof Error && error.name === 'AbortError') {
                  // Client went away mid-continuation — expected, just clean up.
                  suiviDeChaine.fin();
                  await safeCloseMcp();

                  return;
                }

                await reportTerminal('continuation-error');
                logger.error(`continuation streamText failed: ${error instanceof Error ? error.message : error}`);

                /*
                 * `streamText` a levé : SON `onFinish` ne se déclenchera jamais, donc
                 * le compteur ne redescendrait pas et `execute` attendrait jusqu'au
                 * délai maximal. On solde ici la génération qu'on vient de compter.
                 */
                suiviDeChaine.fin();
                await safeCloseMcp();
                dataStream.writeData({
                  type: 'progress',
                  label: API_CHAT_PROGRESS_LABELS.response,
                  status: 'complete',
                  order: progressCounter++,
                  outcome: 'error',
                  message: copy.responseInterrupted,
                } satisfies ProgressAnnotation);
              }

              return;
            } catch (error) {
              /*
               * Last-resort guard for the whole onFinish body — never let a throw
               * here tear down the data stream or leak resources.
               */
              await reportTerminal('continuation-error');
              logger.error(`onFinish failed: ${error instanceof Error ? error.message : error}`);
              await safeCloseMcp();
            } finally {
              /*
               * Cette génération est terminée, quelle qu'en soit l'issue. Si elle a
               * lancé une continuation, celle-ci s'est déjà comptée AVANT son
               * `streamText` — le compteur ne retombe donc pas à zéro entre deux
               * segments et le flux reste ouvert pour le suivant. C'est tout le
               * correctif : sans cela le SDK ferme entre les segments et jette
               * silencieusement tout ce qui suit.
               */
              suiviDeChaine.fin();
            }
          },
        };

        dataStream.writeData({
          type: 'progress',
          label: API_CHAT_PROGRESS_LABELS.response,
          status: 'in-progress',
          order: progressCounter++,
          message: copy.generatingResponse,
        } satisfies ProgressAnnotation);

        /*
         * AGM: settle High effort escalation for THIS request, then announce the
         * routing to the client (mode, multiplier, and the "+0 credit" signal
         * when High effort did NOT need to escalate). Model names never appear
         * in the annotation.
         */
        if (agentRoute) {
          if (!explicitRun && agentSelection.highEffort && agentRoute.escalation) {
            const lastUserTextForHardness = (() => {
              const lastUser = [...processedMessages].reverse().find((message) => message.role === 'user');
              return typeof lastUser?.content === 'string' ? lastUser.content : '';
            })();

            const hardness = await decideTaskHardness({
              task: {
                chatMode,
                lastUserMessage: lastUserTextForHardness,
                contextFileCount: filteredFiles ? Object.keys(filteredFiles).length : 0,
                planFirst: orchestrationPlan.enabled,
                isReasoningModel: false,
              },
              lastUserMessage: lastUserTextForHardness,
              classifier: agentRoute.classifier,
              apiKeys,
              providerSettings,
              serverEnv: context.cloudflare?.env as unknown as Record<string, string>,
            });

            agentEscalated = hardness.hard;
            agentHardnessDecidedBy = hardness.decidedBy;
            agentClassifierUsage = hardness.classifierUsage;
            agentTargetLine = hardness.hard ? agentRoute.escalation : agentRoute.base;

            /*
             * The classifier's own tokens are OUR operating cost: logged to the
             * admin call log (billedToUser=false on the classifier line), never
             * billed to the user. Fire-and-forget.
             */
            const classifierUsage = agentClassifierUsage;

            if (classifierUsage && projectId) {
              void observeTurnEffect(() =>
                recordChatUsage({
                  projectId,
                  provider: classifierUsage.provider,
                  model: classifierUsage.model,
                  inputTokens: classifierUsage.inputTokens,
                  outputTokens: classifierUsage.outputTokens,
                  finishReason: 'classifier',
                  cookieHeader: request.headers.get('Cookie') ?? undefined,
                  source: 'agent-classifier',
                  agentRouting: {
                    mode: agentSelection.mode,
                    highEffort: true,
                    escalated: agentEscalated,
                    turbo: agentSelection.turbo,
                    lineKey: 'classifier',
                    source: 'classifier',
                  },
                }),
              ).catch(() => undefined);
            }
          }

          logger.info(
            JSON.stringify({
              event: 'agent-mode.routed',
              projectId,
              mode: agentSelection.mode,
              highEffort: agentSelection.highEffort,
              turbo: agentSelection.turbo,
              escalated: agentEscalated,
              decidedBy: agentHardnessDecidedBy,
              lineKey: agentTargetLine?.lineKey,
              provider: agentTargetLine?.provider,
              model: agentTargetLine?.model,
              routingVersion: agentRoute.routingVersion,
            }),
          );

          dataStream.writeMessageAnnotation({
            type: 'agentModeRouting',
            mode: agentSelection.mode,
            highEffort: agentSelection.highEffort,
            turbo: agentSelection.turbo,
            escalated: agentEscalated,
            multiplier: agentTargetLine?.multiplier ?? 1,
            routingVersion: agentRoute.routingVersion,

            /*
             * High effort transparency: when ON but the task did not need the
             * escalation, say so — the surcharge is NOT systematic.
             */
            extraCharge: agentSelection.highEffort ? agentEscalated : undefined,
          } as unknown as ContextAnnotation);
        }

        providerCallStartedAt = Date.now();
        suiviDeChaine.debut();

        const result = await streamText({
          explicitRun,
          messages: [...processedMessages],
          forcedRoute: agentTargetLine
            ? { provider: boltProviderName(agentTargetLine.provider), model: agentTargetLine.model }
            : undefined,
          repliDeCarte,
          onBasculeFournisseur: declarerBascule,
          onProviderHealthScope: (scope) => {
            routedTurnHealthScope = scope;
          },
          env: context.cloudflare?.env,
          options,
          apiKeys,
          files,
          providerSettings,
          promptId,
          contextOptimization,
          contextFiles: filteredFiles,
          chatMode,
          designScheme,
          summary,
          messageSliceId,

          /*
           * Audit v3 (H): thread the request's abort signal into the *initial*
           * generation too. Previously only the continuation call (above) got
           * it, so clicking Stop aborted the client read but the provider kept
           * generating the first segment server-side — and kept billing tokens.
           */
          abortSignal: suiviDeChaine.signal,
          agentOrchestrationPlan: orchestrationPlan,
          agentOrchestrationContext,
          agentMemoryContext: agentMemory?.context,

          /*
           * LES RÈGLES DE PROJET N'ARRIVAIENT QUE SUR UNE CONTINUATION.
           *
           * `projectRules` est calculé ligne 937 et l'appel de continuation le
           * passait bien (1927) ; l'appel INITIAL — celui que fait la quasi-
           * totalité des tours, puisqu'une continuation n'existe que si la
           * réponse dépasse la limite de jetons — ne le passait pas. Les règles
           * que l'utilisateur écrit dans son projet étaient donc lues, comptées,
           * journalisées (« rules found », ligne 939) et JAMAIS remises au
           * modèle, sauf sur les réponses assez longues pour être segmentées.
           *
           * Un journal qui annonce une lecture réussie pendant que la donnée
           * n'atteint pas sa destination est la pire forme du défaut : il
           * ressemble à une preuve que ça marche.
           */
          projectRulesContext: projectRules?.context,
          skillsContext: projectSkills?.context,
          webReferenceContext,
          chatId: conversationId,
          identifiantDeMessageStable: identifiantDuMessageDeReponse,
          onModelDecision: (decidedModel, decidedProvider) => {
            routedTurnModel = decidedModel;
            routedTurnProvider = decidedProvider;
          },
          onModelOutput: (receipt) => {
            dataStream.writeMessageAnnotation({ type: 'modelOutput', ...receipt } satisfies ContextAnnotation);
          },
        });

        /*
         * `sendReasoning: true` — `ai@4.3.16` déclare `sendReasoning = false` par
         * défaut : mesuré le 2026-09-28, un tour opus avec la réflexion active sur
         * le fil rendait encore ZÉRO ligne `g:` au navigateur. Épinglé par
         * `reflexion-envoyee-au-client.spec.ts`.
         */
        result.mergeIntoDataStream(
          { ...dataStream, merge: (source) => dataStream.merge(suiviDeChaine.bornerFlux(source)) },
          { sendReasoning: true },
        );

        /*
         * `mergeIntoDataStream` n'est pas attendu — c'est le contrat du SDK, qui
         * inscrit le flux fusionne dans ses promesses en cours. On note l'instant
         * ou `execute` rend la main pour le comparer au premier octet de contenu.
         */
        chronoFlux.executeRenduA = Date.now() - chronoFlux.debut;

        /*
         * ON NE REND LA MAIN QU'À LA FIN DE LA CHAÎNE.
         *
         * Dès qu'`execute` rend la main ET que les flux déjà fusionnés sont
         * épuisés, le SDK FERME. La continuation, elle, fusionne son segment plus
         * tard, depuis `onFinish` : elle arrive après la fermeture et se fait
         * avaler en silence par le `safeEnqueue` du SDK.
         *
         * Attendre la fin de la chaîne garde le flux ouvert d'un segment au suivant.
         * La course avec le délai maximal garantit qu'on rend la main même si un
         * `onFinish` ne vient jamais — un silence ne doit pas devenir une attente
         * sans fin.
         */
        const enVolAvantAttente = suiviDeChaine.enVol();
        const delaiDepasse = await suiviDeChaine.attendre();

        if (
          admitted &&
          reachedNormalTerminal &&
          !delaiDepasse &&
          !suiviDeChaine.signal.aborted &&
          suiviDeChaine.enVol() === 0
        ) {
          if ((await Promise.all(pendingTurnEffects)).every(Boolean)) {
            await admitted.afterTerminal();
          }
        }

        /*
         * LE VERDICT DU FLUX, JOURNALISÉ INCONDITIONNELLEMENT.
         *
         * `chat.stream.closed` vit dans le `flush` du transform de sortie, et un
         * flux avorté ne passe pas par `flush`. Cette ligne-ci ne dépend d'aucune
         * fermeture propre : elle part à la fin d'`execute`, quoi qu'il arrive.
         *
         * ⚠️ CE COMMENTAIRE AFFIRMAIT « ce `flush` NE S'EXÉCUTE JAMAIS : zéro
         * occurrence en production ». C'EST FAUX, et un absolu vieillit mal.
         * Relevé sur les journaux du pod `web`, fenêtre de 48 h close le
         * 2026-09-10 à 11 h UTC : UNE génération (`chat.flux.verdict` = 1,
         * `chat.completion.usage` = 1) et `chat.stream.closed` = 1 — le `flush`
         * s'est donc exécuté sur 1 tour sur 1. Le « zéro » d'origine venait d'un
         * échantillon où les flux avortés dominaient, pas d'une branche morte.
         *
         * Un commentaire qui affirme un fait mesurable porte la DATE et la
         * VALEUR : « rare » et « jamais » ne mènent pas au même geste — on
         * vérifie une branche rare, on ignore une branche morte.
         *
         * `premierDebutMs` départage les deux dernières explications. Si la
         * première génération se compte APRÈS le retour d'`execute`, le
         * compteur vaut zéro au contrôle, le SDK ferme, et l'attente est
         * correcte mais inopérante — ce qui expliquerait une livraison partielle
         * plutôt que complète.
         *
         * `enVolAvantAttente` à zéro et `premierDebutMs` indéfini disent la même
         * chose sous deux angles : on a attendu une chaîne qui n'avait pas
         * commencé.
         *
         * `mode` sur la ligne pour recouper le tour sans ouvrir un second journal.
         *
         * ⚠️ CE COMMENTAIRE DISAIT « cinq cas sur cinq alignaient l'échec sur
         * `economy`/opus ». Le chiffre était juste, la LECTURE était fausse : à
         * cette date TOUTES les générations étaient en opus, l'échantillon ne
         * pouvait donc rien aligner d'autre. Biais d'échantillon, pas corrélation.
         * Mesuré le 2026-09-10 : la cause est l'arrêt du tour entre le préambule et
         * l'implémentation, indépendante du modèle — le même `gpt-4.1` écrit 20
         * fichiers en appel direct depuis ce pod.
         */
        logger.info(
          JSON.stringify({
            event: 'chat.flux.verdict',
            messageId: identifiantDuMessageDeReponse,
            terminalObserved: terminalReported,
            aborted: suiviDeChaine.signal.aborted,
            lastChunkAgeMs: chronoFlux.chunks ? Date.now() - chronoFlux.debut - chronoFlux.dernierChunkA : undefined,
            projectId,
            mode: agentSelection?.mode,
            octets: chronoFlux.octets,
            chunks: chronoFlux.chunks,
            premierContenuMs: chronoFlux.premierContenuA,
            dernierChunkMs: chronoFlux.dernierChunkA,
            executeRenduMs: chronoFlux.executeRenduA,
            premierDebutMs: suiviDeChaine.premierDebutMs(),
            enVolAvantAttente,
            enVolApres: suiviDeChaine.enVol(),
            segments: continuationSegments,
            delaiDepasse,
            dureeMs: Date.now() - chronoFlux.debut,
          }),
        );

        if (suiviDeChaine.signal.aborted && !delaiDepasse) {
          solderUsageConnu('STREAM_ABORTED');
        }

        if (delaiDepasse) {
          /*
           * La borne a déjà clôturé les lectures fusionnées et demandé l’arrêt du fournisseur.
           * Aucun nouveau PUT partiel : la persistance reste liée aux segments terminés.
           */
          solderUsageConnu('CHAIN_DEADLINE');
          void mcpService.close().catch(() => undefined);
          logger.error(
            JSON.stringify({
              event: 'chat.chaine.delai-depasse',
              projectId,
              enVol: suiviDeChaine.enVol(),
            }),
          );

          dataStream.writeData({
            type: 'progress',
            label: API_CHAT_PROGRESS_LABELS.response,
            status: 'complete',
            order: progressCounter++,
            outcome: 'incomplete',
            message: copy.responseInterrupted,
          } satisfies ProgressAnnotation);
        }
      }),
      onError: (error: any) => {
        /*
         * SUR ABANDON, `onFinish` NE S'EXÉCUTE PAS — `onError` OUI.
         *
         * Trou de mon propre correctif, nommé par la chronologie du 2026-09-07 :
         *
         *   23:50:47  Client disconnected — cancelling stream
         *   23:50:49  stream onError code=STREAM_ABORTED
         *   00:02:49  chat.chaine.delai-depasse  enVol: 1
         *
         * Douze minutes exactement après l'abandon. Le compteur ne se soldait
         * que dans le `finally` d'`onFinish` ; sur le chemin d'erreur il restait
         * à 1, et `execute` attendait la borne entière avant de rendre la main.
         * La borne a fait son travail — elle a rendu le trou visible au lieu de
         * laisser la requête ouverte sans fin — mais un client parti ne doit pas
         * coûter douze minutes de connexion retenue.
         *
         * `fin()` est idempotent vis-à-vis du verdict : si `onFinish` s'exécute
         * aussi, le compteur passe sous zéro et la garde `<= 0` a déjà résolu.
         */
        suiviDeChaine.fin();

        /*
         * Release this request's MCP clients (stdio child processes / HTTP
         * transports) on the error path too. The success/terminal paths close
         * them in onFinish and the abort handler covers client disconnects, but a
         * generation error WITHOUT a disconnect previously leaked them. Idempotent.
         */
        void mcpService.close();

        /*
         * A pre-flight quota block throws ChatQuotaError so the agent never
         * stalls silently. Serialise it as a JSON error part so the client's
         * handleError can JSON.parse the statusCode/message and render the quota
         * alert, instead of the opaque "Custom error: [...]" string below.
         */
        if (error instanceof ChatQuotaError) {
          logger.info(`stream onError code=${error.code} (quota)`);

          return serializeLocalizedStreamError(error);
        }

        const code = suiviDeChaine.delaiDepasse()
          ? 'CHAIN_DEADLINE'
          : clientDisconnected
            ? 'STREAM_ABORTED'
            : classifyStreamError(error);

        const detail = error?.message ? ` (${error.message})` : '';

        logger.info(`stream onError code=${code}${detail}`);

        /*
         * PORTER AU REGISTRE CE QUI A ÉTÉ RÉELLEMENT CONSOMMÉ AVANT L'ABANDON.
         *
         * `flushUsage` vit dans `onFinish`, qui ne s'exécute pas ici : un tour
         * arrêté par l'utilisateur ne coûtait donc RIEN au quota et n'apparaissait
         * nulle part dans le registre, alors que le fournisseur, lui, avait bien
         * facturé. C'est la troisième occurrence du mécanisme que le commentaire
         * de `flushUsage` décrit pour les deux sorties « length ».
         *
         * On n'enregistre que ce qu'on SAIT : les jetons du résumé et de la
         * sélection de contexte, déjà accumulés parce que leurs propres
         * `onFinish` se sont exécutés. Ceux de la génération interrompue ne nous
         * sont pas rendus par le SDK sur ce chemin — on ne les devine pas.
         */
        solderUsageConnu(code);

        /*
         * Signaler la panne au repli multi-fournisseur. La sonde d'un jeton de
         * `stream-text` attrape déjà le cas « crédit à sec » AVANT la génération,
         * mais elle ne peut rien voir d'une panne qui n'apparaît qu'en cours de
         * flux (429 sous charge, 5xx, coupure réseau). Marquer ici fait partir le
         * tour SUIVANT chez le fournisseur de repli au lieu de re-provoquer la
         * même erreur. Un abandon client n'est pas une panne fournisseur.
         */
        if (!suiviDeChaine.delaiDepasse() && !clientDisconnected && routedTurnProvider) {
          const kind = classifyProviderFailure(error);

          /*
           * Seuls les échecs de CLÉ (crédit, clé refusée, quota de la clé) sont
           * les mêmes pour tout le monde et peuvent écarter le fournisseur pour le
           * pod. Un 5xx ou un délai sur UN tour reste dans sa portée : décision du
           * 2026-09-28, « un seul échec d'un seul utilisateur ne pénalise pas les
           * autres ». Une vraie panne du fournisseur est vue par la sonde d'un
           * jeton de `stream-text`, qui mesure le fournisseur et non un tour.
           */
          if (echecDeCle(kind) && routedTurnHealthScope?.provider === routedTurnProvider) {
            markProviderUnhealthy(routedTurnHealthScope, kind, kind);
          } else if (kind) {
            logger.warn(
              JSON.stringify({
                event: 'chat.fournisseur.echec-requete',
                portee: 'requete',
                provider: routedTurnProvider,
                kind,
              }),
            );
          }
        }

        /*
         * F18 — count a GENUINE provider/stream error toward the admin 24h error
         * rate. A client disconnect (STREAM_ABORTED) is the user's doing, not a
         * provider fault, so it is excluded; quota blocks already returned above.
         * Fire-and-forget; uses the routed provider/model captured by onModelDecision.
         * If the error fired before the model resolved, there is nothing to attribute,
         * so the metric is skipped.
         */
        const failedProvider = routedTurnProvider;

        if (projectId && !suiviDeChaine.delaiDepasse() && !clientDisconnected && failedProvider) {
          void observeTurnEffect(
            (effectDispatch) =>
              recordProviderMetric({
                effectDispatch,
                projectId,
                provider: failedProvider,
                model: routedTurnModel,
                latencyMs: Date.now() - providerCallStartedAt,
                errored: true,
                cookieHeader: request.headers.get('Cookie') ?? undefined,
              }),
            'provider-metric',
          );
        }

        /*
         * Serialise as a structured JSON error part carrying the stable code and
         * retryability. English retains the provider diagnostic; French maps the
         * code to reviewed copy so SDK details and secrets never reach the UI.
         */
        return serializeLocalizedStreamError(error);
      },
    }).pipeThrough(
      new TransformStream({
        transform: (chunk, controller) => {
          if (!lastChunk) {
            lastChunk = ' ';
          }

          if (typeof chunk === 'string') {
            if (chunk.startsWith('g') && !lastChunk.startsWith('g')) {
              controller.enqueue(encoder.encode(`0: "<div class=\\"__boltThought__\\">"\n`));
            }

            if (lastChunk.startsWith('g') && !chunk.startsWith('g')) {
              controller.enqueue(encoder.encode(`0: "</div>\\n"\n`));
            }
          }

          lastChunk = chunk;

          let transformedChunk = chunk;

          if (typeof chunk === 'string' && chunk.startsWith('g')) {
            let content = chunk.split(':').slice(1).join(':');

            if (content.endsWith('\n')) {
              content = content.slice(0, content.length - 1);
            }

            transformedChunk = `0:${content}\n`;
          }

          // Convert the string stream to a byte stream
          const str = typeof transformedChunk === 'string' ? transformedChunk : JSON.stringify(transformedChunk);
          const octets = encoder.encode(str);

          /*
           * Le premier octet de CONTENU (partie `0:`), distingue des annotations
           * (`2:`, `8:`) : c'est lui qui manque dans les reponses tronquees, et
           * son horodatage tranche la question.
           */
          chronoFlux.chunks += 1;
          chronoFlux.octets += octets.length;
          chronoFlux.dernierChunkA = Date.now() - chronoFlux.debut;

          if (!chronoFlux.premierContenuA && str.startsWith('0:')) {
            chronoFlux.premierContenuA = chronoFlux.dernierChunkA;
          }

          controller.enqueue(octets);
        },
        flush: (controller) => {
          /*
           * If the stream ended while still emitting reasoning tokens (the model
           * was truncated mid-thought), the opening __boltThought__ div was never
           * closed by the next non-`g` chunk. Close it here so the rest of the
           * persisted message isn't swallowed into the (hidden) thought block.
           */
          if (typeof lastChunk === 'string' && lastChunk.startsWith('g')) {
            controller.enqueue(encoder.encode(`0: "</div>\\n"\n`));
          }

          /*
           * LE VERDICT DU FLUX. Une reponse saine porte des milliers d'octets et un
           * `premierContenuMs` non nul ; une reponse tronquee porte quelques
           * centaines d'octets et `premierContenuMs: 0` — le contenu n'est jamais
           * parti. `executeRenduMs` dit si la fonction avait deja rendu la main.
           */
          logger.info(
            JSON.stringify({
              event: 'chat.stream.closed',
              projectId,
              messageId: identifiantDuMessageDeReponse,
              terminalObserved: terminalReported,
              finishReason: terminalFinishReason ?? null,
              octets: chronoFlux.octets,
              chunks: chronoFlux.chunks,
              premierContenuMs: chronoFlux.premierContenuA,
              dernierChunkMs: chronoFlux.dernierChunkA,
              executeRenduMs: chronoFlux.executeRenduA,
              dureeMs: Date.now() - chronoFlux.debut,
            }),
          );
        },
      }),
    );

    return new Response(dataStream, {
      status: 200,
      headers: responseHeaders({
        'Content-Type': 'text/event-stream; charset=utf-8',
        Connection: 'keep-alive',
        'Cache-Control': 'no-cache',
        'Text-Encoding': 'chunked',
      }),
    });
  } catch (error: any) {
    logger.error(error);

    const explicitFailure = explicitRunFailure(error);

    if (explicitFailure) {
      return new Response(JSON.stringify(explicitFailure), {
        status: explicitFailure.statusCode,
        headers: responseHeaders({ 'Content-Type': 'application/json' }),
      });
    }

    const errorCode = classifyStreamError(error);
    const rawMessage = typeof error?.message === 'string' ? error.message : '';

    const classified = buildChatStreamErrorPayload(error);
    const creditExhausted = classified.code === 'PROVIDER_CREDITS_EXHAUSTED';

    const errorResponse = {
      ...classified,
      message: localizeApiChatStreamError(
        language,
        errorCode,
        creditExhausted ? classified.message : rawMessage || copy.unexpectedError,
      ),
      statusCode: creditExhausted ? classified.statusCode : error.statusCode || classified.statusCode,
      isRetryable: classified.isRetryable && error.isRetryable !== false,
      provider: error.provider || 'unknown',
    };

    if (!creditExhausted && error.message?.includes('API key')) {
      return new Response(
        JSON.stringify({
          ...errorResponse,
          message: copy.invalidApiKey,
          statusCode: 401,
          isRetryable: false,
        }),
        {
          status: 401,
          headers: responseHeaders({ 'Content-Type': 'application/json' }),
          statusText: 'Unauthorized',
        },
      );
    }

    return new Response(JSON.stringify(errorResponse), {
      status: errorResponse.statusCode,
      headers: responseHeaders({ 'Content-Type': 'application/json' }),
      statusText: 'Error',
    });
  }
}

interface AccountConnectionResponse {
  id: string;
  provider: string;
  externalAccountLabel: string;
  scopes: string[];
  status: 'active' | 'needs_reconnect' | 'revoked';
}

/**
 * Detect which connectors the latest user message references and, when
 * a needed provider is not already covered by an active UserConnection,
 * emit a connection_request data part into the chat stream so the
 * client can render an inline Connect card.
 *
 * The detection runs against the prompt only (recent generated code is
 * not yet stitched back into the chat route — the agent orchestration
 * already has it). Account-level connections are fetched best-effort:
 * a failed fetch silently disables the surfacing so chat never breaks
 * because of a connector-side error.
 */
async function emitConnectorConnectionRequests(input: {
  dataStream: { writeMessageAnnotation: (annotation: JSONValue) => void };
  language: string;
  processedMessages: Messages;
  projectId?: string;
  request: Request;
}): Promise<void> {
  const latestUserMessage = [...input.processedMessages].reverse().find((message) => message.role === 'user');

  if (!latestUserMessage) {
    return;
  }

  const prompt = typeof latestUserMessage.content === 'string' ? latestUserMessage.content : '';

  if (!prompt) {
    return;
  }

  const detected = detectConnectorNeeds({ prompt, language: input.language });

  if (detected.length === 0) {
    return;
  }

  let accountConnections: AccountConnectionResponse[] = [];

  try {
    const response = await apiRequest<{ connections: AccountConnectionResponse[] }>(
      input.request,
      '/api/account/connections',
    );
    accountConnections = response.connections ?? [];
  } catch {
    /*
     * Best-effort: the chat continues even if the account-connections
     * lookup is unreachable. The card will simply not pre-populate
     * existingAccountConnections.
     */
    accountConnections = [];
  }

  for (const need of detected) {
    const matchingAccount = accountConnections.find(
      (connection) => connection.provider === need.provider && connection.status === 'active',
    );

    /*
     * The Phase 1 minimum-viable detection emits a request whenever the
     * provider is mentioned. The client-side card de-duplicates against
     * the project's actual link state when the user clicks Connect; the
     * cost of a spurious card is small compared to the cost of missing
     * one.
     */

    const existingAccountConnections: ExistingAccountConnection[] = matchingAccount
      ? [
          {
            userConnectionId: matchingAccount.id,
            accountLabel: matchingAccount.externalAccountLabel,
            scopes: matchingAccount.scopes,
            scopesMatch: true,
          },
        ]
      : [];

    let dataPart: ConnectorDataPart;

    try {
      dataPart = createConnectionRequestDataPart({
        messageId: generateId(),
        provider: need.provider,
        reason: formatApiChatCopy(input.language, 'connectorReason', { provider: need.provider }),
        resumeToken: generateId(),
        existingAccountConnections: existingAccountConnections.length > 0 ? existingAccountConnections : undefined,
        language: input.language,
      });
    } catch {
      /*
       * Unknown provider in the catalog — skip silently. The detection
       * catalog and the data-part catalog can drift while new providers
       * are being added; the safer behaviour is to fall through rather
       * than crash the chat.
       */
      continue;
    }

    /*
     * The connector annotation is not in the typed ContextAnnotation
     * union because its discriminated payload would break the
     * JSONObject constraint of writeMessageAnnotation. We cast through
     * JSONValue so the client renderer (which structurally matches
     * type === 'connector') still picks it up.
     */
    input.dataStream.writeMessageAnnotation({
      type: 'connector',
      payload: dataPart.payload as unknown as JSONValue,
    });
  }

  /*
   * projectId is not consumed yet because the per-project link state
   * ships with the IDE Integrations panel in Phase 3; the parameter
   * stays here so the call sites already pass it.
   */
  void input.projectId;
}
