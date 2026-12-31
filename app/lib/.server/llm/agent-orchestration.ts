import type { Message } from 'ai';
import { stripInternalAgentScaffolding } from '~/lib/chat/agent-message-scaffolding';
import { readRuntimeEnv } from '~/lib/modules/llm/runtime-env';
import { refusExpliciteDeFichiers } from '~/lib/runtime/annonce-sans-artefact';

export type AgentRoleId = 'architect' | 'frontend' | 'backend' | 'devops' | 'qa';

export type AgentOrchestrationMode = 'parallel-subagents' | 'single-model-lanes';

export type AgentOrchestrationRole = {
  id: AgentRoleId;
  title: string;
  responsibility: string;
  output: string;
};

export type AgentOrchestrationPlan = {
  enabled: boolean;
  mode: AgentOrchestrationMode;
  reason: string;
  roles: AgentOrchestrationRole[];
};

export type AgentOrchestrationEnv = Record<string, string | undefined> | undefined;

export type AgentExecutionResult = {
  roleId: AgentRoleId;
  status: 'complete' | 'partial' | 'failed';
  summary: string;
  files?: string[];
  risks?: string[];
  verification?: string[];
  outputState?: 'empty' | 'actions_without_report' | 'report' | 'invalid_report' | 'interrupted';
  emittedFiles?: string[];
  verificationState?: 'not_observed';
  reportedStatus?: 'partial' | 'failed';
};

export type AgentConsensusOutput = {
  algorithm: 'QUORUM' | 'BYZANTINE_PBFT' | 'WEIGHTED_PLURALITY';
  outcome: 'ACCEPTED' | 'REJECTED' | 'PARTIAL' | 'ABSTAINED';
  threshold: number;
  agreementScore: number;
  rounds: number;
  durationMs: number;
  claimVotes: Array<{
    claim: string;
    type: 'risk' | 'verification' | 'file';
    supporters: AgentRoleId[];
    dissenters: AgentRoleId[];
    abstainers?: AgentRoleId[];
    agreementRatio: number;
    decision: 'accepted' | 'rejected' | 'inconclusive';
  }>;
  conflicts: Array<{
    type: 'file-overlap' | 'risk-disagreement' | 'verification-gap' | 'role-failure';
    description: string;
    involvedRoles: AgentRoleId[];
    severity: 'low' | 'medium' | 'high';
  }>;
  consolidated?: {
    summary: string;
    acceptedRisks: string[];
    acceptedVerification: string[];
    agreedVerificationClaims?: string[];
    acceptedFiles: string[];
    rejectedClaims: Array<{ claim: string; type: 'risk' | 'verification' | 'file' }>;
  };
};

export type AgentExecutionResponse = {
  runId: string;
  status: 'complete' | 'partial' | 'failed';
  results: AgentExecutionResult[];
  consensus?: AgentConsensusOutput;
};

export type AgentExecutionAnnotation = {
  type: 'agentExecution';
  runId: string;
  status: 'complete' | 'partial' | 'failed';
  results: AgentExecutionResult[];
  consensus?: {
    algorithm: AgentConsensusOutput['algorithm'];
    outcome: AgentConsensusOutput['outcome'];
    threshold: number;
    agreementScore: number;
    rounds: number;
    durationMs: number;
    claimVotes: Array<{
      claim: string;
      type: 'risk' | 'verification' | 'file';
      supporters: AgentRoleId[];
      dissenters: AgentRoleId[];
      agreementRatio: number;
      decision: 'accepted' | 'rejected' | 'inconclusive';
    }>;
    conflicts: AgentConsensusOutput['conflicts'];
    consolidated?: AgentConsensusOutput['consolidated'];
  };
};

/** Model reports are declarations; neither legacy nor new payloads contain execution receipts. */
function normalizeExecutionEvidence(execution: AgentExecutionResponse): AgentExecutionResponse {
  const consolidated = execution.consensus?.consolidated;
  return {
    ...execution,
    results: execution.results.map((result) => ({ ...result, verificationState: 'not_observed' })),
    ...(execution.consensus
      ? {
          consensus: {
            ...execution.consensus,
            ...(consolidated
              ? {
                  consolidated: {
                    ...consolidated,
                    acceptedVerification: [],
                    agreedVerificationClaims: [
                      ...new Set([
                        ...(consolidated.agreedVerificationClaims ?? []),
                        ...(consolidated.acceptedVerification ?? []),
                      ]),
                    ],
                  },
                }
              : {}),
          },
        }
      : {}),
  };
}

export function buildAgentExecutionAnnotation(execution: AgentExecutionResponse): AgentExecutionAnnotation {
  const safeExecution = normalizeExecutionEvidence(execution);

  const annotation: AgentExecutionAnnotation = {
    type: 'agentExecution',
    runId: safeExecution.runId,
    status: safeExecution.status,
    results: safeExecution.results,
  };

  if (safeExecution.consensus) {
    annotation.consensus = {
      algorithm: safeExecution.consensus.algorithm,
      outcome: safeExecution.consensus.outcome,
      threshold: safeExecution.consensus.threshold,
      agreementScore: safeExecution.consensus.agreementScore,
      rounds: safeExecution.consensus.rounds,
      durationMs: safeExecution.consensus.durationMs,
      claimVotes: safeExecution.consensus.claimVotes.map((vote) => ({
        claim: vote.claim,
        type: vote.type,
        supporters: vote.supporters,
        dissenters: vote.dissenters,
        agreementRatio: vote.agreementRatio,
        decision: vote.decision,
      })),
      conflicts: safeExecution.consensus.conflicts,
      ...(safeExecution.consensus.consolidated ? { consolidated: safeExecution.consensus.consolidated } : {}),
    };
  }

  return annotation;
}

export class AgentExecutorError extends Error {
  constructor(
    message: string,
    readonly code: 'not-configured' | 'http-error' | 'invalid-response' | 'timeout' | 'network-error',
  ) {
    super(message);
    this.name = 'AgentExecutorError';
  }
}

const complexBuildSignals = [
  'app',
  'application',
  'dashboard',
  'saas',
  'clone',
  'auth',
  'database',
  'backend',
  'api',
  'websocket',
  'deploy',
  'production',
  'responsive',
  'mobile',
  'tests',
  'full-stack',
  'fullstack',
];

export const ECODE_AGENT_ROLES: AgentOrchestrationRole[] = [
  {
    id: 'architect',
    title: 'Architect',
    responsibility: 'Define system architecture, data model, API contracts, state boundaries, and integration order.',
    output: 'Architecture notes, file structure, domain model, API/data contracts, and verification plan.',
  },
  {
    id: 'frontend',
    title: 'Frontend',
    responsibility:
      'Build UI components, pages, layouts, state management, accessibility, responsive behavior, loading states, and error states.',
    output: 'Complete typed frontend code with every visible control wired to meaningful behavior.',
  },
  {
    id: 'backend',
    title: 'Backend',
    responsibility:
      'Build API routes, validation, persistence adapters, auth/session boundaries, realtime handlers, and server-side error handling.',
    output: 'Complete typed backend/API implementation with validated request and response contracts.',
  },
  {
    id: 'devops',
    title: 'DevOps',
    responsibility:
      'Create runtime scripts, dependency setup, environment examples, build config, and deploy configuration.',
    output: 'Runnable package scripts, environment documentation, Docker/deploy config when relevant.',
  },
  {
    id: 'qa',
    title: 'QA',
    responsibility: 'Write critical-path tests, verify build/typecheck, inspect preview behavior, and fix failures.',
    output: 'Automated tests plus a concise verification report tied to the implemented workflow.',
  },
];

function getTextContent(message: Omit<Message, 'id'> | Message): string {
  if (typeof message.content === 'string') {
    return message.content;
  }

  if (Array.isArray(message.parts)) {
    return message.parts
      .map((part) => (part.type === 'text' ? part.text : ''))
      .join('\n')
      .trim();
  }

  return '';
}

/**
 * Le texte que l'UTILISATEUR a écrit, sans ce que nous y ajoutons.
 *
 * Le composeur préfixe chaque message de `[Model: …]`, `[Provider: …]` et d'une
 * enveloppe `<vibecore_agent_request>` d'environ 390 caractères. Mesurer la
 * complexité sur le message brut, c'est mesurer NOTRE préambule : mesuré en
 * production le 2026-09-30, « Crée le fichier note.txt. Rien d'autre. » (70
 * caractères) arrivait à 466, franchissait le seuil de 180, et lançait des
 * sous-agents qui réécrivaient `package.json`. L'enveloppe contient aussi
 * « applied », qui suffisait à lui seul à allumer le signal `app`.
 */
export function texteDeLUtilisateur(message: Omit<Message, 'id'> | Message): string {
  return stripInternalAgentScaffolding(getTextContent(message))
    .replace(/\[(?:Model|Provider): [^\]\n]*\]\s*/g, '')
    .trim();
}

export function shouldUseAgentOrchestration(
  messages: Array<Omit<Message, 'id'> | Message>,
  chatMode?: string,
  options?: { planFirst?: boolean },
): boolean {
  if (chatMode !== 'build') {
    return false;
  }

  const lastUserMessage = [...messages].reverse().find((message) => message.role === 'user');
  const content = lastUserMessage ? texteDeLUtilisateur(lastUserMessage).toLowerCase() : '';

  if (!content) {
    return false;
  }

  /*
   * L'UTILISATEUR A DIT NON AUX FICHIERS : pas de sous-agents. Leur consigne de
   * rôle leur ordonne d'écrire (« Write the files you own »), et elle arrive
   * APRÈS la sienne. Mesuré en production le 2026-09-30 : « N'écris aucun
   * fichier », l'agent principal obéit, et l'architecte et la QA écrivent
   * `docs/ARCHITECTURE.md` et un test. Même le bouton « Plan » ne passe pas
   * outre : les rôles existent pour écrire.
   */
  if (refusExpliciteDeFichiers(content)) {
    return false;
  }

  /*
   * Plan mode (the composer's "Plan" toggle) is an explicit user request to
   * decompose-and-plan, so honour it even for short prompts — otherwise enabling
   * Plan does nothing visible for a terse request, which reads as a dead toggle.
   */
  if (options?.planFirst) {
    return true;
  }

  return content.length >= 180 || complexBuildSignals.some((signal) => content.includes(signal));
}

/** User-facing build effort tier from the composer's power controls. */
export type AgentBuildTier = 'lite' | 'power' | 'max';

/**
 * Map the composer's power controls to a parallel-agent cap, so the
 * Lite/Economy/Power selector + High-power boost VISIBLY change how many
 * specialist agents run (previously the controls were cosmetic and every
 * request silently ran all 5 lanes).
 *
 * Lite = 1 (single lane → orchestration disabled, fastest/cheapest), Economy = 3
 * (balanced default), Power = 5 (full roster). High-power bumps the cap by one
 * (capped at the roster size) so the boost is observable. Pure + exported for
 * unit testing.
 */
export function parallelAgentsForBuildTier(tier?: AgentBuildTier, highPowerModel?: boolean): number {
  const base = tier === 'lite' ? 1 : tier === 'max' ? ECODE_AGENT_ROLES.length : 3;
  const boosted = highPowerModel ? base + 1 : base;

  return Math.max(1, Math.min(boosted, ECODE_AGENT_ROLES.length));
}

/**
 * Clamp the specialist-lane roster to the org plan's parallel-agent entitlement.
 *
 * Pure + exported so the plan-gating (Starter=1, Core=2, Pro=10, …) is unit
 * testable. The plan limit is the headline pricing differentiator
 * ('Up to 2 / 10 parallel agents'); without clamping every tier silently runs
 * all 5 fixed roles, making the entitlement decorative. When `parallelAgents`
 * is undefined we keep the full roster (caller hasn't resolved a plan yet), and
 * we always keep at least the Architect lane when at least one agent is
 * entitled so the orchestration still produces a coherent decomposition.
 */
export function clampRolesToParallelLimit(
  roles: AgentOrchestrationRole[],
  parallelAgents?: number,
): AgentOrchestrationRole[] {
  if (parallelAgents === undefined || !Number.isFinite(parallelAgents)) {
    return roles;
  }

  const limit = Math.floor(parallelAgents);

  if (limit <= 0) {
    return [];
  }

  return roles.slice(0, Math.min(limit, roles.length));
}

export function buildAgentOrchestrationPlan(input: {
  messages: Array<Omit<Message, 'id'> | Message>;
  chatMode?: string;
  subagentsAvailable?: boolean;

  /*
   * The org plan's parallel-agent entitlement (CreditBillingPlan.parallelAgents:
   * Starter=1, Core=2, Pro=10, Enterprise=50). When provided we clamp the lane
   * roster to it; a plan that allows only a single agent (Starter) disables
   * parallel orchestration entirely and degrades to a single-model lane. When
   * omitted (caller hasn't resolved a plan) the full 5-role roster is kept so
   * behaviour is unchanged for callers that don't yet pass the entitlement.
   */
  parallelAgents?: number;

  /*
   * The composer's "Plan" toggle. When set, orchestration is allowed even for a
   * short prompt (an explicit user request to plan-and-decompose).
   */
  planFirst?: boolean;

  /*
   * Roles the prompt-driven planner decided are actually needed for THIS request
   * (createAgentPlan). When provided, the roster is filtered to these roles
   * (then still clamped by parallelAgents) instead of always running all 5 —
   * this is what makes the fan-out a tailored plan rather than a fixed roster.
   * Omitted (planner unavailable / failed) keeps the full roster (fail-open).
   */
  selectedRoleIds?: AgentRoleId[];
}): AgentOrchestrationPlan {
  const complexEnough = shouldUseAgentOrchestration(input.messages, input.chatMode, { planFirst: input.planFirst });

  const selected =
    input.selectedRoleIds && input.selectedRoleIds.length
      ? ECODE_AGENT_ROLES.filter((role) => input.selectedRoleIds!.includes(role.id))
      : ECODE_AGENT_ROLES;

  const roles = complexEnough ? clampRolesToParallelLimit(selected, input.parallelAgents) : [];

  /*
   * A plan that entitles fewer than 2 parallel agents (Starter) can't run the
   * multi-lane fan-out at all: with a single lane there is nothing to
   * orchestrate, so fall back to a normal single-lane response.
   */
  const enabled = complexEnough && roles.length >= 2;

  return {
    enabled,
    mode: enabled && input.subagentsAvailable ? 'parallel-subagents' : 'single-model-lanes',
    reason: enabled
      ? 'Complex build request detected; split the work into specialist lanes and integrate the result before responding.'
      : 'Single-lane response is sufficient for this request.',
    roles: enabled ? roles : [],
  };
}

export function areParallelSubagentsAvailable(env?: AgentOrchestrationEnv): boolean {
  /*
   * Use readRuntimeEnv (globalThis.process.env), not bare process.env: the vite node
   * polyfill shims process.env to {} in the web-pod SSR bundle, so a bare-process.env
   * fallback silently disabled the feature even when the deployment set the vars.
   */
  const flag = env?.ECODE_PARALLEL_SUBAGENTS_ENABLED ?? readRuntimeEnv('ECODE_PARALLEL_SUBAGENTS_ENABLED');
  const endpoint = env?.ECODE_SUBAGENT_EXECUTOR_URL ?? readRuntimeEnv('ECODE_SUBAGENT_EXECUTOR_URL');

  return flag === '1' && Boolean(endpoint?.trim());
}

export function getSubagentExecutorUrl(env?: AgentOrchestrationEnv): string | undefined {
  return env?.ECODE_SUBAGENT_EXECUTOR_URL ?? readRuntimeEnv('ECODE_SUBAGENT_EXECUTOR_URL');
}

export function getSubagentExecutorToken(env?: AgentOrchestrationEnv): string | undefined {
  /*
   * Fall back to AI_GATEWAY_SHARED_SECRET (the chart-owned secret already on
   * every pod, used to authenticate /chat/completions) so parallel sub-agents
   * can be enabled with just a flag + URL — no dedicated executor token / Secret
   * Manager entry required. The ai-gateway applies the same fallback for the
   * expected token, so both sides agree.
   */
  return (
    env?.ECODE_SUBAGENT_EXECUTOR_TOKEN ??
    readRuntimeEnv('ECODE_SUBAGENT_EXECUTOR_TOKEN') ??
    env?.AI_GATEWAY_SHARED_SECRET ??
    readRuntimeEnv('AI_GATEWAY_SHARED_SECRET')
  );
}

/**
 * Build the JSON body POSTed to the sub-agent executor. Pure + exported so the
 * provider/model threading (every lane must run on the user's selected model,
 * not the gateway default) is unit-testable without a live fetch. `provider`
 * and `model` are only included when non-blank so the executor falls back to
 * its own default when the caller has nothing to thread.
 */
export function buildAgentRunRequestBody(input: {
  plan: AgentOrchestrationPlan;
  messages: Array<Omit<Message, 'id'> | Message>;
  provider?: string;
  model?: string;
  rateLimitKey?: string;

  /*
   * The project this run belongs to. Threaded to the executor so the persisted
   * AgentRow row gets its projectId FK-equivalent set — the multi-agent consensus
   * panel scopes its query by AgentRun.projectId, so without this every run is
   * saved project-less and the panel shows nothing. Distinct from rateLimitKey
   * (which also happens to carry the project id but is a rate-limit discriminator,
   * not persisted).
   */
  projectId?: string;
}): {
  mode: AgentOrchestrationMode;
  roles: AgentOrchestrationRole[];
  messages: Array<{ role: Message['role']; content: string }>;
  provider?: string;
  model?: string;
  rateLimitKey?: string;
  projectId?: string;
} {
  const provider = input.provider?.trim();
  const model = input.model?.trim();
  const projectId = input.projectId?.trim();

  return {
    mode: input.plan.mode,
    roles: input.plan.roles,
    messages: input.messages.map((message) => ({
      role: message.role,
      content: getTextContent(message),
    })),
    ...(provider ? { provider } : {}),
    ...(model ? { model } : {}),
    ...(input.rateLimitKey ? { rateLimitKey: input.rateLimitKey } : {}),
    ...(projectId ? { projectId } : {}),
  };
}

function isAgentExecutionResponse(value: unknown): value is AgentExecutionResponse {
  if (!value || typeof value !== 'object') {
    return false;
  }

  const candidate = value as AgentExecutionResponse;

  return (
    typeof candidate.runId === 'string' &&
    ['complete', 'partial', 'failed'].includes(candidate.status) &&
    Array.isArray(candidate.results) &&
    candidate.results.every(
      (result) =>
        result &&
        typeof result === 'object' &&
        ['architect', 'frontend', 'backend', 'devops', 'qa'].includes((result as AgentExecutionResult).roleId) &&
        ['complete', 'partial', 'failed'].includes((result as AgentExecutionResult).status) &&
        typeof (result as AgentExecutionResult).summary === 'string',
    )
  );
}

export async function executeAgentOrchestration(input: {
  env?: AgentOrchestrationEnv;
  plan: AgentOrchestrationPlan;
  messages: Array<Omit<Message, 'id'> | Message>;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;

  /*
   * The provider/model the user selected in the composer. Threaded into the
   * executor body so every specialist lane AND the consensus run on the SAME
   * model the user picked, instead of silently falling back to the gateway's
   * first-configured provider's hardcoded default (e.g. gpt-4.1). Omitted from
   * the body when blank so the executor keeps its own default behaviour.
   */
  provider?: string;
  model?: string;

  /*
   * Per-tenant key for the executor's rate limiter (e.g. the project id). Without
   * it the gateway falls back to the caller pod's IP, collapsing every tenant into
   * one shared rate-limit bucket.
   */
  rateLimitKey?: string;

  /* Project id persisted on the AgentRun so the consensus panel can find this run. */
  projectId?: string;

  /*
   * Caller-supplied cancellation (e.g. the chat request's AbortSignal). Combined
   * with the internal timeout so cancelling mid-run aborts the upstream fetch
   * immediately instead of billing every lane until the timeout fires.
   */
  signal?: AbortSignal;
}): Promise<AgentExecutionResponse> {
  if (!input.plan.enabled || input.plan.mode !== 'parallel-subagents') {
    throw new AgentExecutorError('Parallel sub-agent execution is not enabled for this request.', 'not-configured');
  }

  const endpoint = getSubagentExecutorUrl(input.env);

  if (!endpoint?.trim()) {
    throw new AgentExecutorError('ECODE_SUBAGENT_EXECUTOR_URL is not configured.', 'not-configured');
  }

  const controller = new AbortController();

  /*
   * One-shot POST that waits for the WHOLE parallel run (all lanes + consensus)
   * to finish, so the deadline must cover a realistic multi-lane build. 60s was
   * too short and failed slow-but-healthy runs (then downgrading to
   * single-model-lanes); 180s aligns with the executor's own lane budgets.
   */
  const timeout = setTimeout(() => controller.abort(), input.timeoutMs ?? 180_000);
  const fetcher = input.fetchImpl ?? fetch;
  const token = getSubagentExecutorToken(input.env)?.trim();

  /*
   * Abort the upstream fetch when EITHER the internal timeout fires OR the caller
   * cancels (e.g. the user stops the chat). Without the caller signal a cancelled
   * chat leaves every lane streaming until the timeout, billing the org for work
   * nobody is watching.
   */
  const fetchSignal = input.signal ? AbortSignal.any([controller.signal, input.signal]) : controller.signal;

  try {
    const response = await fetcher(new URL('/v1/agent-runs', endpoint).toString(), {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(
        buildAgentRunRequestBody({
          plan: input.plan,
          messages: input.messages,
          provider: input.provider,
          model: input.model,
          rateLimitKey: input.rateLimitKey,
          projectId: input.projectId,
        }),
      ),
      signal: fetchSignal,
    });

    if (!response.ok) {
      throw new AgentExecutorError(`Sub-agent executor returned HTTP ${response.status}.`, 'http-error');
    }

    const payload = (await response.json()) as unknown;

    if (!isAgentExecutionResponse(payload)) {
      throw new AgentExecutorError('Sub-agent executor returned an invalid response shape.', 'invalid-response');
    }

    return normalizeExecutionEvidence(payload);
  } catch (error) {
    if (error instanceof AgentExecutorError) {
      throw error;
    }

    if ((error as { name?: string }).name === 'AbortError') {
      throw new AgentExecutorError('Sub-agent executor timed out.', 'timeout');
    }

    throw new AgentExecutorError(
      (error as { message?: string }).message ?? 'Sub-agent executor request failed.',
      'network-error',
    );
  } finally {
    clearTimeout(timeout);
  }
}

/** Per-lane streaming event emitted by the ai-gateway /v1/agent-runs/stream SSE. */
export type AgentLaneStreamEvent =
  | { type: 'lane-start'; roleId: AgentRoleId; title: string }
  | { type: 'lane-delta'; roleId: AgentRoleId; content: string }
  | { type: 'lane-done'; roleId: AgentRoleId; result: AgentExecutionResult }
  | {
      type: 'run-done';
      runId: string;
      status: AgentExecutionResponse['status'];
      results: AgentExecutionResult[];
      consensus?: AgentConsensusOutput;
    }
  | { type: 'error'; error: string };

/**
 * Assemble a best-effort {@link AgentExecutionResponse} from the lanes that have
 * already completed or emitted output when a stream fails mid-run.
 *
 * Pure + exported so the double-billing guard is unit-testable. When the SSE
 * breaks AFTER output or a `lane-done` event but BEFORE a clean `run-done`
 * (gateway-sent `error`, missing run-done, or an idle timeout with partial
 * output), the lanes already executed and were billed on the gateway. Returning
 * a partial aggregate built from those lanes lets the caller proceed instead of
 * falling back to {@link executeAgentOrchestration}, which would POST a brand-new
 * /v1/agent-runs and re-run (and re-bill) every specialist lane. The status is
 * always `partial` because the run did not finish cleanly.
 */
export function buildPartialExecutionFromLanes(
  completedLanes: AgentExecutionResult[],
  runId: string,
  observedOutput: ReadonlyMap<AgentRoleId, string> = new Map(),
  observedNonEmptyRoles: ReadonlySet<AgentRoleId> = new Set(),
): AgentExecutionResponse | undefined {
  const results = [...completedLanes];
  const completedRoles = new Set(completedLanes.map((lane) => lane.roleId));

  for (const [roleId, content] of observedOutput) {
    if (completedRoles.has(roleId) || (!content.trim() && !observedNonEmptyRoles.has(roleId))) {
      continue;
    }

    // Only closed file actions count as emitted; none count as persisted or tested.
    const emittedFiles = new Set<string>();

    for (const action of content.matchAll(/<boltAction\b([^>]*?)>(?:(?!<boltAction\b)[\s\S])*?<\/boltAction\s*>/gi)) {
      const attributes = action[1];
      const type = /(?:^|\s)type\s*=\s*(["'])(.*?)\1/i.exec(attributes)?.[2];
      const path = /(?:^|\s)filePath\s*=\s*(["'])(.*?)\1/i.exec(attributes)?.[2];

      if (type === 'file' && path?.trim()) {
        emittedFiles.add(path.trim());
      }
    }
    results.push({
      roleId,
      status: 'partial',
      summary: '',
      outputState: 'interrupted',
      emittedFiles: [...emittedFiles],
      verificationState: 'not_observed',
    });
  }

  if (results.length === 0) {
    return undefined;
  }

  return normalizeExecutionEvidence({ runId, status: 'partial', results });
}

/**
 * Streaming variant of {@link executeAgentOrchestration}: consumes the ai-gateway
 * SSE so the IDE can render each specialist sub-agent token-by-token live, then
 * returns the final aggregate. `onEvent` is called for every lane event as it
 * arrives. Falls back semantics identical to the non-streaming call (throws
 * AgentExecutorError so api.chat can fall back to single-model lanes) ONLY while
 * no lane has emitted output or completed; once a lane emits output (and incurs cost on the
 * gateway), a mid-run failure resolves to a partial aggregate instead of
 * throwing, so the caller does not re-run and double-bill the whole fan-out.
 */
export async function executeAgentOrchestrationStream(input: {
  env?: AgentOrchestrationEnv;
  plan: AgentOrchestrationPlan;
  messages: Array<Omit<Message, 'id'> | Message>;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;

  /*
   * The provider/model the user selected in the composer. Threaded so the
   * streamed specialist lanes + consensus run on the user's chosen model, not
   * the gateway's hardcoded default. See {@link executeAgentOrchestration}.
   */
  provider?: string;
  model?: string;
  rateLimitKey?: string;

  /* Project id persisted on the AgentRun so the consensus panel can find this run. */
  projectId?: string;

  /*
   * Caller-supplied cancellation (e.g. the chat request's AbortSignal). Combined
   * with the idle timeout so cancelling mid-stream aborts the upstream SSE
   * immediately instead of streaming every lane until the idle deadline.
   */
  signal?: AbortSignal;
  onEvent: (event: AgentLaneStreamEvent) => void;
}): Promise<AgentExecutionResponse> {
  if (!input.plan.enabled || input.plan.mode !== 'parallel-subagents') {
    throw new AgentExecutorError('Parallel sub-agent execution is not enabled for this request.', 'not-configured');
  }

  const endpoint = getSubagentExecutorUrl(input.env);

  if (!endpoint?.trim()) {
    throw new AgentExecutorError('ECODE_SUBAGENT_EXECUTOR_URL is not configured.', 'not-configured');
  }

  const controller = new AbortController();

  /*
   * IDLE timeout, not a total-lifetime deadline. A fixed setTimeout over the
   * whole stream aborted healthy long-running parallel runs - exactly the heavy
   * case this feature targets (up to 5 specialist LLM lanes streaming real
   * output, which can exceed 90s of wall-clock while tokens are actively
   * flowing). Re-arm on every reader.read() that returns bytes so we only abort
   * when the connection has genuinely stalled for `idleMs`.
   */
  const idleMs = input.timeoutMs ?? 90_000;

  let idleTimer: ReturnType<typeof setTimeout> | undefined;

  const armIdle = () => {
    if (idleTimer) {
      clearTimeout(idleTimer);
    }

    idleTimer = setTimeout(() => controller.abort(), idleMs);
  };

  armIdle();

  const fetcher = input.fetchImpl ?? fetch;
  const token = getSubagentExecutorToken(input.env)?.trim();

  /*
   * Abort the upstream SSE when EITHER the idle timeout fires OR the caller
   * cancels (e.g. the user stops the chat). Without the caller signal a cancelled
   * chat leaves every lane streaming until the idle deadline, billing the org for
   * work nobody is watching.
   */
  const fetchSignal = input.signal ? AbortSignal.any([controller.signal, input.signal]) : controller.signal;

  /*
   * Hoisted so the finally can cancel it on ANY abnormal exit (error/timeout/abort),
   * releasing the lock and closing the upstream SSE connection instead of leaking it.
   */
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;

  /*
   * Hoisted above the try so the catch can build a partial aggregate from lanes
   * that already completed (and were billed) before a mid-run failure.
   */
  const completedLanes: AgentExecutionResult[] = [];

  /*
   * Observe at most 1,048,576 JavaScript characters per lane (not bytes).
   * This does not bound the existing SSE frame buffer. Oversized lanes still
   * suppress replay; file metadata beyond this prefix is conservatively omitted.
   */
  const observedOutput = new Map<AgentRoleId, string>();
  const observedNonEmptyRoles = new Set<AgentRoleId>();
  const maxObservedCharacters = 1024 * 1024;
  const plannedRoles = new Set(input.plan.roles.map((role) => role.id));

  let streamRunId: string | undefined;

  try {
    const response = await fetcher(new URL('/v1/agent-runs/stream', endpoint).toString(), {
      method: 'POST',
      headers: {
        accept: 'text/event-stream',
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(
        buildAgentRunRequestBody({
          plan: input.plan,
          messages: input.messages,
          provider: input.provider,
          model: input.model,
          rateLimitKey: input.rateLimitKey,
          projectId: input.projectId,
        }),
      ),
      signal: fetchSignal,
    });

    if (!response.ok || !response.body) {
      throw new AgentExecutorError(`Sub-agent executor returned HTTP ${response.status}.`, 'http-error');
    }

    reader = response.body.getReader();

    const decoder = new TextDecoder();

    let buffer = '';
    let final: AgentExecutionResponse | undefined;

    for (;;) {
      const { value, done } = await reader.read();

      // Cancellation also wins when the transport closes without throwing.
      input.signal?.throwIfAborted();

      if (done) {
        break;
      }

      // Bytes received: the stream is alive, so reset the idle deadline.
      armIdle();

      buffer += decoder.decode(value, { stream: true });

      // SSE frames are separated by a blank line.
      let boundary = buffer.indexOf('\n\n');

      while (boundary !== -1) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        boundary = buffer.indexOf('\n\n');

        const dataLine = frame.split('\n').find((line) => line.startsWith('data:'));

        if (!dataLine) {
          continue;
        }

        let event: AgentLaneStreamEvent | undefined;

        try {
          event = JSON.parse(dataLine.slice(5).trim()) as AgentLaneStreamEvent;
        } catch {
          continue;
        }

        if (!event) {
          continue;
        }

        if (event.type === 'error') {
          throw new AgentExecutorError(event.error || 'Sub-agent stream error.', 'http-error');
        }

        if (event.type === 'lane-delta' && typeof event.content === 'string' && plannedRoles.has(event.roleId)) {
          if (event.content.trim()) {
            observedNonEmptyRoles.add(event.roleId);
          }

          const prior = observedOutput.get(event.roleId) ?? '';
          observedOutput.set(event.roleId, (prior + event.content).slice(0, maxObservedCharacters));
        }

        if (event.type === 'lane-done') {
          event = { ...event, result: { ...event.result, verificationState: 'not_observed' } };
        } else if (event.type === 'run-done') {
          event = { type: 'run-done', ...normalizeExecutionEvidence(event) };
        }

        input.signal?.throwIfAborted();
        input.onEvent(event);

        /*
         * A consumer may stop the run while handling this frame. Do not publish
         * any buffered successor or return a completed/partial cancelled run.
         */
        input.signal?.throwIfAborted();

        if (event.type === 'lane-done') {
          completedLanes.push(event.result);
        }

        if (event.type === 'run-done') {
          streamRunId = event.runId;
          final = { runId: event.runId, status: event.status, results: event.results, consensus: event.consensus };
        }
      }
    }

    if (!final || !isAgentExecutionResponse(final)) {
      /*
       * No clean run-done, but lanes already ran and were billed on the gateway.
       * Resolve to a partial aggregate so the caller does NOT re-POST a fresh
       * /v1/agent-runs and double-bill the whole fan-out. Only throw (triggering
       * the single-model-lanes fallback) when nothing completed or emitted output.
       */
      const partial = buildPartialExecutionFromLanes(
        completedLanes,
        streamRunId ?? `partial-${Date.now()}`,
        observedOutput,
        observedNonEmptyRoles,
      );

      if (partial) {
        return partial;
      }

      throw new AgentExecutorError('Sub-agent stream ended without a run-done event.', 'invalid-response');
    }

    return final;
  } catch (error) {
    /*
     * User-initiated cancellation must always propagate: the caller's re-fetch
     * short-circuits on the already-aborted signal, and surfacing partial work
     * for an explicit stop is wrong. For every OTHER mid-run failure, if lanes
     * already emitted output or completed we return their partial aggregate
     * rather than throwing, so the caller does not re-run and double-bill.
     */
    const callerAborted = Boolean(input.signal?.aborted);

    if (!callerAborted) {
      const partial = buildPartialExecutionFromLanes(
        completedLanes,
        streamRunId ?? `partial-${Date.now()}`,
        observedOutput,
        observedNonEmptyRoles,
      );

      if (partial) {
        return partial;
      }
    }

    if (error instanceof AgentExecutorError) {
      throw error;
    }

    if ((error as { name?: string }).name === 'AbortError') {
      throw new AgentExecutorError('Sub-agent executor timed out.', 'timeout');
    }

    throw new AgentExecutorError(
      (error as { message?: string }).message ?? 'Sub-agent executor request failed.',
      'network-error',
    );
  } finally {
    if (idleTimer) {
      clearTimeout(idleTimer);
    }

    /*
     * Cancel the body reader so an early break/throw never leaks the upstream
     * connection (no-op once the stream has already completed normally).
     */
    if (reader) {
      void reader.cancel().catch(() => undefined);
    }
  }
}

export function createAgentExecutionContext(response: AgentExecutionResponse): string {
  const results = response.results
    .map((result) => {
      const details = [
        `Role: ${result.roleId}`,
        `Status: ${result.status}`,
        `Summary: ${result.summary}`,
        result.files?.length ? `Files: ${result.files.join(', ')}` : undefined,
        result.risks?.length ? `Risks: ${result.risks.join('; ')}` : undefined,
        result.outputState ? `Output state: ${result.outputState}` : undefined,
        result.emittedFiles?.length
          ? `Emitted file actions (not confirmed persisted): ${result.emittedFiles.join(', ')}`
          : undefined,
        'Verification state: not_observed',
        result.verification?.length
          ? `Verification claims (not observed): ${result.verification.join('; ')}`
          : undefined,
      ].filter(Boolean);

      return details.join('\n');
    })
    .join('\n\n');

  return `
<ecode_subagent_results>
Run: ${response.runId}
Status: ${response.status}

${results}
</ecode_subagent_results>
`;
}

/**
 * Render the prompt-driven plan into the system prompt so the integrating model
 * (and the single-model-lanes fallback) actually follows the decomposition the
 * planner produced, instead of re-deriving its own. Pure + exported.
 */
export function createAgentPlanContext(tasks: Array<{ title: string; roleId: AgentRoleId }>): string {
  if (!tasks.length) {
    return '';
  }

  const lines = tasks.map((task, index) => `    ${index + 1}. [${task.roleId}] ${task.title}`).join('\n');

  return `
<ecode_agent_plan>
  This request was decomposed into the following ordered sub-tasks. Implement ALL
  of them, keep them mutually consistent, and do not skip any:
${lines}
</ecode_agent_plan>
`;
}

export function createAgentOrchestrationPrompt(plan: AgentOrchestrationPlan): string {
  if (!plan.enabled) {
    return '';
  }

  const roleLines = plan.roles
    .map((role) => `    - ${role.title}: ${role.responsibility} Output: ${role.output}`)
    .join('\n');

  return `
<ecode_agent_orchestration>
  Mode: ${plan.mode}
  Requirement:
    - Before editing, decompose the work across these specialist lanes.
    - Execute independent lanes in parallel when sub-agent execution is actually available.
    - When sub-agent execution is not available, simulate the lanes internally but still integrate into one coherent codebase.
    - Do not expose lane notes as a substitute for working code; final output must be implemented, runnable, and verified.
  Lanes:
${roleLines}
  Integration gate:
    - Resolve imports, shared types, data contracts, state flow, runtime scripts, and tests across lanes.
    - Run the relevant verification commands and fix failures before claiming completion.
</ecode_agent_orchestration>
`;
}
