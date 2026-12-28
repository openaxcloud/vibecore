import type { ActionState } from '~/lib/runtime/action-runner';

/**
 * The three terminal-or-in-progress states a bundled "Creating Project…" artifact
 * card can be in. A `start` action that is still `running` counts as finished
 * (the dev server stays up), so it does not keep the card spinning.
 */
export type BundledArtifactState = 'running' | 'complete' | 'failed' | 'unconfirmed';

/**
 * Derive the display state for a bundled artifact (the primary "agent is building
 * your app" surface for new-project creation and snapshot restore).
 *
 * Previously the card had only two states — spinner or green check — computed from
 * `!actions.find(a => a.status !== 'complete' && !(start && running))`. A `failed`
 * or `aborted` action (an interrupted `npm install`, a Ctrl+C between actions, or a
 * failed file write) kept that predicate truthy forever, so the card spun on
 * "Creating Project…" indefinitely with no indication the setup actually failed.
 *
 * This folds the action list into an explicit tri-state:
 *  - `failed`   — at least one action is `failed` or `aborted`.
 *  - `complete` — no failures and every action is `complete` (a still-`running`
 *                 `start` action does not block completion).
 *  - `running`  — otherwise (something is still pending/running).
 */
export function deriveBundledArtifactState(actions: ActionState[]): BundledArtifactState {
  if (actions.some((action) => action.status === 'failed' || action.status === 'aborted')) {
    return 'failed';
  }

  const stillWorking = actions.some(
    (action) => action.status === 'pending' || (action.status === 'running' && action.type !== 'start'),
  );

  if (stillWorking) {
    return 'running';
  }

  return actions.some((action) => action.status === 'unconfirmed') ? 'unconfirmed' : 'complete';
}

/**
 * The first failure reason in a bundled artifact, if any. `aborted` actions carry
 * no `error` field (only `failed` does), so they fall back to a generic message so
 * the card can still explain that setup stopped.
 */
export function firstBundledFailureReason(actions: ActionState[]): string | undefined {
  for (const action of actions) {
    if (action.status === 'failed') {
      return action.error || 'Project setup failed.';
    }

    if (action.status === 'aborted') {
      return 'Setup was stopped before it finished.';
    }
  }

  return undefined;
}

/**
 * BUG-AGENT-003 — l'issue de l'orchestration doit peser sur le statut affiché.
 *
 * La ligne de statut du run (« Agent · Terminé · 100 % ») se calcule à partir
 * des seules annotations `progress`, qui décrivent les ACTIONS. Un run dont les
 * cinq voies parallèles échouent et dont le consensus est rejeté à 0 % voit donc
 * ses écritures de fichiers réussir et s'affiche « Terminé 100 % » — alors que
 * le panneau Agent, lui, affiche honnêtement « Plan 0/5 » et « Rejeté ».
 *
 * Deux surfaces, deux vérités contradictoires sur le même run. Ce prédicat
 * fournit la moitié manquante, pour que la ligne de statut ne puisse plus
 * annoncer un succès complet quand l'orchestration a échoué.
 *
 * Volontairement étroit : seuls un `status: 'failed'` explicite et un consensus
 * `REJECTED` comptent. Un run `partial` reste `partial` — le dégrader en échec
 * serait aussi mensonger, dans l'autre sens.
 */
export function isAgentRunFailed(annotations: unknown): boolean {
  if (!Array.isArray(annotations)) {
    return false;
  }

  for (const entry of annotations) {
    if (typeof entry !== 'object' || entry === null) {
      continue;
    }

    const annotation = entry as {
      type?: unknown;
      status?: unknown;
      consensus?: { outcome?: unknown } | null;
    };

    if (annotation.type !== 'agentExecution') {
      continue;
    }

    if (annotation.status === 'failed') {
      return true;
    }

    if (annotation.consensus && annotation.consensus.outcome === 'REJECTED') {
      return true;
    }
  }

  return false;
}

/**
 * BUG-UX-AGENT-DONE-FALSE — le complément de `isAgentRunFailed`, pour la zone
 * grise que le prédicat étroit laisse volontairement passer.
 *
 * `isAgentRunFailed` ne compte que l'échec franc (`status: 'failed'`, consensus
 * `REJECTED`). Mais en live, un run « Partial · 20% agreement » avec un plan à
 * 0/N rôles complétés s'affichait quand même « Agent · Terminé · 100 % » : le
 * pourcentage vient du ratio d'actions de fichiers, pas de l'orchestration.
 *
 * Ce prédicat détecte cette zone grise SANS la requalifier en échec (ce qui
 * mentirait dans l'autre sens) : le run est bien allé au bout, mais pas
 * proprement. L'appelant l'affiche « Terminé avec des erreurs ».
 *
 * Signaux retenus, tous issus de l'annotation `agentExecution` :
 *  - `status: 'partial'` — l'orchestrateur lui-même dit « partiel » ;
 *  - au moins un rôle du plan non `complete` (le « Plan 0/N » du panneau Agent) ;
 *  - consensus non `ACCEPTED` (`PARTIAL`, `ABSTAINED`) ;
 *  - accord mesuré sous le seuil exigé (`agreementScore < threshold`).
 */
export function isAgentRunDegraded(annotations: unknown): boolean {
  if (!Array.isArray(annotations)) {
    return false;
  }

  for (const entry of annotations) {
    if (typeof entry !== 'object' || entry === null) {
      continue;
    }

    const annotation = entry as {
      type?: unknown;
      status?: unknown;
      results?: Array<{ status?: unknown } | null> | null;
      consensus?: { outcome?: unknown; agreementScore?: unknown; threshold?: unknown } | null;
    };

    if (annotation.type !== 'agentExecution') {
      continue;
    }

    if (annotation.status === 'partial') {
      return true;
    }

    if (
      Array.isArray(annotation.results) &&
      annotation.results.some((result) => result != null && result.status !== 'complete')
    ) {
      return true;
    }

    const consensus = annotation.consensus;

    if (consensus) {
      if (consensus.outcome !== undefined && consensus.outcome !== 'ACCEPTED') {
        return true;
      }

      if (
        typeof consensus.agreementScore === 'number' &&
        typeof consensus.threshold === 'number' &&
        consensus.agreementScore < consensus.threshold
      ) {
        return true;
      }
    }
  }

  return false;
}
