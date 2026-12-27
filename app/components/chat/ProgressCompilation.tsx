import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { API_CHAT_PROGRESS_LABELS } from '~/lib/i18n/catalogs/api-chat';
import {
  formatChatResidualsCopy,
  formatChatResidualsNumber,
  getChatResidualsCopy,
  localizePersistedProgressMessage,
} from '~/lib/i18n/catalogs/chat-residuals';
import type { ProgressAnnotation } from '~/types/context';

/**
 * Thin, one-line agent status bar (agent-panel UX refonte, point 2).
 *
 * Replaces the old tall "Agent tool calls" banner + gauges + expandable list.
 * Renders a single line — "⟳ Agent · <phase> · <pct>%" — with a 2px progress
 * underline, so the agent's streamed answer stays the primary content and the
 * panel keeps its height. Individual tool calls now live inline in the message
 * (see ToolInvocations), so this only surfaces the current phase.
 */
/**
 * L'état affiché est DÉRIVÉ des signaux réellement disponibles, jamais déduit
 * d'une absence d'activité (BUG-QA-AGENT-PROGRESS-001).
 *
 * Le composant ne connaissait que `in-progress` et `complete` — le type
 * `ProgressAnnotation` n'a pas d'état d'erreur. Après une erreur TERMINALE, plus
 * aucune annotation n'est `in-progress` et toutes ne sont pas `complete` : il
 * affichait donc la COCHE VERTE et « Terminé » avec la barre figée à 67 %,
 * c'est-à-dire un succès qui ne vérifie pas ce qu'il annonce.
 *
 * `streaming` et `failed` viennent de l'appelant, qui les connaît (`isStreaming`,
 * `llmErrorAlert`). Règle : on n'affiche « terminé » QUE si tout est réellement
 * complet ; toute autre fin est un état « interrompu » explicite.
 */
export function deriveProgressState({
  completedCount,
  totalCount,
  hasActiveWork,
  streaming,
  failed,
  degraded,
  refused,
}: {
  completedCount: number;
  totalCount: number;
  hasActiveWork: boolean;
  streaming?: boolean;
  failed?: boolean;

  /**
   * BUG-UX-AGENT-DONE-FALSE — le % vient du ratio d'ACTIONS DE FICHIERS, pas de
   * la santé du projet. Un run peut donc finir « 100 % » avec 51 erreurs dans
   * Problèmes, un consensus à 20 % d'accord et un aperçu en erreur. `degraded`
   * porte ces signaux de santé (Problèmes > 0, consensus partiel/accord faible,
   * rôles du plan non complétés, alerte d'aperçu) : quand il est vrai, la fin de
   * run s'affiche « Terminé avec des erreurs », jamais un succès total.
   */
  degraded?: boolean;

  /**
   * La demande a été REFUSÉE avant tout travail (quota épuisé). Le serveur écrit
   * alors une seule annotation `quota-exceeded` au statut `complete` : elle porte
   * le message du refus, pas une étape faite. Sans ce signal, 1 étape « faite »
   * sur 1 donnait « Interrompu · 100 % », barre pleine, pour un tour jamais parti.
   */
  refused?: boolean;
}): 'working' | 'done' | 'done-with-issues' | 'interrupted' | 'not-started' {
  if (refused && totalCount === 0 && !streaming) {
    return 'not-started';
  }

  if (failed) {
    return 'interrupted';
  }

  if (streaming) {
    return 'working';
  }

  if (hasActiveWork) {
    /*
     * ANNOTATION VIVANTE, FLUX MORT — le cas de l'Arrêt.
     *
     * `hasActiveWork` ne connaît que le CONTENU des annotations, jamais le fait
     * que le flux est terminé. Sur un Arrêt, le SDK avale l'AbortError sans
     * appeler `onFinish` ni `onError` : `setData(undefined)` — qui ne vit que
     * dans `onFinish` — ne s'exécute jamais, et la dernière annotation écrite
     * par le serveur, `{response, in-progress}`, reste dans `data` pour
     * toujours. `failed` reste faux (un abandon ne produit pas d'erreur) et
     * `streaming` retombe à faux. L'ancienne condition rendait donc 'working' :
     * l'anneau tournait indéfiniment sous un composeur libéré, l'interface
     * disant deux choses contraires à la fois. Rien ne le rattrapait — aucune
     * annotation terminale n'arriverait jamais, la connexion étant coupée.
     *
     * Un flux mort avec du travail annoncé vivant est une INTERRUPTION, pas du
     * travail. `streaming === false` explicitement, et non `!streaming` : un
     * appelant qui ne renseigne pas le signal ne sait pas si le flux vit, et on
     * ne convertit pas une ignorance en interruption.
     */
    return streaming === false ? 'interrupted' : 'working';
  }

  if (!(totalCount > 0 && completedCount === totalCount)) {
    return 'interrupted';
  }

  // Terminé sans erreur ET sans reste : le seul cas où « terminé » est vrai.
  return degraded ? 'done-with-issues' : 'done';
}

export default function ProgressCompilation({
  data,
  streaming,
  failed,
  degraded,
  phaseOnly = false,
}: {
  phaseOnly?: boolean;
  data?: ProgressAnnotation[];
  streaming?: boolean;
  failed?: boolean;
  degraded?: boolean;
}) {
  const { i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language;
  const copy = getChatResidualsCopy(language);

  const progressList = useMemo(() => {
    if (!data?.length) {
      return [] as ProgressAnnotation[];
    }

    const progressMap = new Map<string, ProgressAnnotation>();

    for (const item of data) {
      const existing = progressMap.get(item.label);

      /*
       * A replay cannot revoke a terminal failure. order restarts for each request,
       * so a new attempt must supply its own annotation list.
       */
      if (existing?.outcome === 'error' || existing?.outcome === 'incomplete') {
        continue;
      }

      if (existing && existing.status === 'complete' && !item.outcome) {
        continue;
      }

      progressMap.set(item.label, item);
    }

    return Array.from(progressMap.values()).sort((a, b) => a.order - b.order);
  }, [data]);

  if (progressList.length === 0) {
    return null;
  }

  // Un refus n'est pas une étape : il ne compte ni au total ni dans le pourcentage.
  const workList = progressList.filter((item) => !REFUSAL_LABELS.has(item.label));
  const refused = workList.length < progressList.length;
  const completedCount = workList.filter((item) => item.status === 'complete').length;
  const totalCount = workList.length;
  const progressPercent = totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 0;
  const hasActiveWork = progressList.some((item) => item.status === 'in-progress');

  const terminalFailure = progressList.some((item) => item.outcome === 'incomplete' || item.outcome === 'error');

  const state = deriveProgressState({
    completedCount,
    totalCount,
    hasActiveWork,
    streaming,
    failed: failed || terminalFailure,
    degraded,
    refused,
  });

  const activeItem = progressList.find((item) => item.status === 'in-progress') ?? progressList.at(-1);
  const localizedMessage = localizePersistedProgressMessage(activeItem?.message, language);

  const phase =
    state === 'working'
      ? formatPhase(localizedMessage, copy['chatResiduals.progress.working'])
      : state === 'done'
        ? copy['chatResiduals.progress.done']
        : state === 'done-with-issues'
          ? copy['chatResiduals.progress.doneWithIssues']
          : state === 'not-started'
            ? copy['chatResiduals.progress.notStarted']
            : copy['chatResiduals.progress.interrupted'];

  const showProgress = !phaseOnly && (state === 'working' || state === 'done');
  const formattedPercent = formatChatResidualsNumber(progressPercent, language);

  return (
    <div
      className="bolt-agent-statusline relative flex items-center gap-2 w-full px-3 py-1.5 text-xs border-b border-bolt-elements-borderColor bg-bolt-elements-background-depth-1"
      role="status"
      aria-live="polite"
      aria-label={
        state === 'not-started'
          ? copy['chatResiduals.progress.ariaNotStarted']
          : state === 'interrupted'
            ? copy['chatResiduals.progress.ariaInterrupted']
            : state === 'done-with-issues'
              ? copy['chatResiduals.progress.ariaDoneWithIssues']
              : phaseOnly
                ? `${copy['chatResiduals.progress.agent']}, ${phase}`
                : formatChatResidualsCopy(copy['chatResiduals.progress.aria'], { phase, percent: formattedPercent })
      }
      data-active-work={state === 'working' ? 'true' : 'false'}
      data-progress-state={state}
    >
      <span
        className={`${
          state === 'working'
            ? 'i-svg-spinners:90-ring-with-bg text-bolt-elements-item-contentAccent'
            : state === 'done'
              ? 'i-ph:check-circle-fill text-emerald-500'
              : // 'done-with-issues' et 'interrupted' : jamais de coche verte.
                'i-ph:warning-circle-fill text-amber-500'
        } text-sm shrink-0`}
        aria-hidden
      />
      <span className="shrink-0 font-medium text-bolt-elements-textPrimary">
        {copy['chatResiduals.progress.agent']}
      </span>
      <span className="text-bolt-elements-textSecondary truncate">· {phase}</span>
      {showProgress && (
        <>
          <span className="[margin-inline-start:auto] shrink-0 tabular-nums text-bolt-elements-textSecondary">
            {formatChatResidualsCopy(copy['chatResiduals.progress.percent'], { percent: formattedPercent })}
          </span>
          <span
            className="pointer-events-none absolute inset-x-0 bottom-0 h-[2px] bg-bolt-elements-background-depth-3"
            aria-hidden
          >
            <span
              className="block h-full transition-[width] duration-300 bg-bolt-elements-item-contentAccent"
              style={{ width: `${progressPercent}%` }}
            />
          </span>
        </>
      )}
    </div>
  );
}

const REFUSAL_LABELS: ReadonlySet<string> = new Set([API_CHAT_PROGRESS_LABELS.quotaExceeded]);

function formatPhase(message: string | undefined, fallback: string) {
  return (message ?? '').replace(/\s+/g, ' ').trim() || fallback;
}
