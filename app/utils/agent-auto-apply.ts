/**
 * Decide whether an AI-generated file patch can be applied automatically
 * (Replit-style auto-apply) or whether the user must still review it.
 *
 * Contract: auto-apply is always enabled. Every pending proposal — future
 * and existing — is accepted silently. The
 * `isRiskyAgentPatchPath` predicate stays exported as a passive signal
 * (callers can label which files would have been "risky" in the review
 * queue), but it does NOT short-circuit the auto-accept; making the
 * setting is surfaced in Settings as read-only policy information.
 *
 * The predicates are pure so they stay cheap to call from React effects
 * and have full unit-test coverage.
 */

/**
 * Substring matches: file is risky if its relative path ends with one of
 * these (case-insensitive). Use this for fixed, well-known filenames where
 * the basename is enough to identify the file.
 */
export const RISKY_AGENT_PATCH_PATH_SUFFIXES: readonly string[] = [
  'package.json',
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lockb',
  'tsconfig.json',
  'jsconfig.json',
  'wrangler.toml',
  'wrangler.jsonc',
];

/**
 * Pattern matches: file is risky when its basename matches one of these
 * regexes. Use this for file families like `vite.config.*`, `.env*`, etc.
 */
export const RISKY_AGENT_PATCH_BASENAME_PATTERNS: readonly RegExp[] = [
  /^vite\.config\.(?:c|m)?[jt]sx?$/i,
  /^tailwind\.config\.(?:c|m)?[jt]sx?$/i,
  /^postcss\.config\.(?:c|m)?[jt]sx?$/i,
  /^next\.config\.(?:c|m)?[jt]sx?$/i,
  /^remix\.config\.(?:c|m)?[jt]sx?$/i,
  /^astro\.config\.(?:c|m)?[jt]sx?$/i,
  /^svelte\.config\.(?:c|m)?[jt]sx?$/i,
  /^\.env(?:\.[a-z0-9_.-]+)?$/i,
];

function normalizeRelativePath(input: string): string {
  return input.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
}

function basenameOf(input: string): string {
  const normalized = normalizeRelativePath(input);
  const slash = normalized.lastIndexOf('/');

  return slash === -1 ? normalized : normalized.slice(slash + 1);
}

/**
 * True when the agent should NOT silently auto-apply a patch to this path.
 * Returns false on empty / unusable input so callers fall back to "treat as
 * safe" instead of throwing.
 */
export function isRiskyAgentPatchPath(relativePath: string | null | undefined): boolean {
  if (!relativePath || typeof relativePath !== 'string') {
    return false;
  }

  const normalized = normalizeRelativePath(relativePath).toLowerCase();

  if (RISKY_AGENT_PATCH_PATH_SUFFIXES.some((suffix) => normalized === suffix || normalized.endsWith(`/${suffix}`))) {
    return true;
  }

  const basename = basenameOf(normalized);

  return RISKY_AGENT_PATCH_BASENAME_PATTERNS.some((pattern) => pattern.test(basename));
}

export interface AutoApplyDecisionInput {
  /** Whether auto-apply is enabled (the inverse of "require review of AI changes"). */
  autoApplyEnabled: boolean;

  /** Current proposal status — only `'pending'` is eligible for auto-apply. */
  status: string;

  /** La proposition vient d'un morceau en flux : pas finie (voir `AgentPatchProposal.enFlux`). */
  enFlux?: boolean;
  awaitingBatch?: boolean;
  stopped?: boolean;

  /** Fermée par le filet de fin de flux : contenu incomplet, jamais appliqué automatiquement. */
  tronquee?: boolean;

  /** Ne se combine pas avec ce que l'utilisateur a enregistré : attend sa revue (voir `AgentPatchProposal.conflit`). */
  conflit?: boolean;

  /** Relue de la base à la réouverture : attend la revue (voir `AgentPatchProposal.relueDeLaBase`). */
  relueDeLaBase?: boolean;
  validationDiagnostic?: { scope: 'file' | 'batch' };
}

export interface AutoApplyAttemptKeyInput {
  /** Stable proposal identifier, usually `${artifactId}:${actionId}`. */
  id: string;

  /** Updated whenever the proposal content/status is refreshed. */
  updatedAt: string;

  /** Proposed file content for this exact attempt. */
  proposedContent: string;
}

/**
 * Auto-apply a proposal only when auto-apply is enabled AND the proposal is
 * still pending. When the user has turned ON "Require review of AI changes"
 * (`autoApplyEnabled === false`) the proposal stays pending for the review
 * queue instead of being accepted silently.
 */
export function shouldAutoApplyPatch(input: AutoApplyDecisionInput): boolean {
  return input.autoApplyEnabled && input.status === 'pending' && !input.stopped && hasNoReviewBlockers(input);
}

/** A retry must never turn a technical failure into permission to overwrite or finish a fragment. */
export function canRetryAgentPatchAutomatically(input: Omit<AutoApplyDecisionInput, 'autoApplyEnabled'>): boolean {
  return (input.status === 'pending' || input.status === 'failed') && !input.stopped && hasNoReviewBlockers(input);
}

/** A fresh generation may replace a stopped failure, but must not overwrite a review decision. */
export function canSupersedeFailedAgentPatch(input: Omit<AutoApplyDecisionInput, 'autoApplyEnabled'>): boolean {
  return input.status === 'failed' && hasNoReviewBlockers(input);
}

function hasNoReviewBlockers(input: Omit<AutoApplyDecisionInput, 'autoApplyEnabled'>): boolean {
  return (
    !input.enFlux &&
    !input.awaitingBatch &&
    !input.tronquee &&
    !input.conflit &&
    input.validationDiagnostic?.scope !== 'batch' &&
    !input.relueDeLaBase
  );
}

/**
 * Builds a per-version key for the auto-apply effect. The proposal id alone
 * is not enough because the agent may regenerate the same action after a
 * validation failure. Using the content and timestamp lets the effect retry
 * genuinely new patch versions while avoiding an infinite loop for the same
 * failing proposal.
 */
export function autoApplyAttemptKey(input: AutoApplyAttemptKeyInput): string {
  return `${input.id}:${input.updatedAt}:${input.proposedContent.length}`;
}

/**
 * LES PROPOSITIONS QUE LA FILE DE REVUE DU CHAT MONTRE.
 *
 * Sans application automatique : toutes celles en attente. AVEC (le réglage
 * par défaut) : celles que l'application automatique ne prendra JAMAIS — un
 * conflit avec ce que l'utilisateur a enregistré, une proposition relue de la
 * base, une écriture tronquée, un échec. La file restait vide dans ce mode :
 * ces propositions attendaient une revue que personne ne voyait.
 *
 * Jamais une proposition encore en flux ou en cours d'application : elle va
 * aboutir d'elle-même.
 */
export function propositionsAMontrer<T extends Omit<AutoApplyDecisionInput, 'autoApplyEnabled'>>(
  propositions: readonly T[],
  autoApplyEnabled: boolean,
): T[] {
  if (!autoApplyEnabled) {
    return [...propositions];
  }

  return propositions.filter(
    (proposition) =>
      !proposition.enFlux &&
      !proposition.awaitingBatch &&
      proposition.status !== 'applying' &&
      !shouldAutoApplyPatch({ ...proposition, autoApplyEnabled: true }),
  );
}
