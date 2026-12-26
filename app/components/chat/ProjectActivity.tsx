import { useTranslation } from 'react-i18next';
import { getAssistantMessageCopy } from '~/lib/i18n/catalogs/assistant-message';
import type { ActionState } from '~/lib/runtime/action-runner';

type Phase = 'preparing' | 'building' | 'checking' | 'preview' | 'unverified' | 'failed' | 'stopped';

/** A command completing, or a port starting, does not prove a working preview. */
export function projectPhase(actions: ActionState[]): Phase {
  if (actions.some((action) => action.status === 'failed')) {
    return 'failed';
  }

  if (actions.some((action) => action.status === 'aborted')) {
    return 'stopped';
  }

  const current = actions.find((action) => action.status === 'running' && action.type !== 'start');

  if (
    current?.type === 'shell' &&
    /^(?:npm|pnpm|yarn) (?:run )?(?:build|test|check|lint|typecheck)(?:\s|$)/.test(current.content.trim())
  ) {
    return 'checking';
  }

  if (current) {
    return 'building';
  }

  if (actions.some((action) => action.status === 'pending')) {
    return 'preparing';
  }

  if (actions.some((action) => action.type === 'start' && action.status === 'running')) {
    return 'preview';
  }

  return 'unverified';
}

export function ProjectActivity({ phase }: { phase: Phase }) {
  const { i18n } = useTranslation();
  const copy = getAssistantMessageCopy(i18n.resolvedLanguage ?? i18n.language);
  const issue = phase === 'failed' || phase === 'stopped';

  return (
    <div
      role="status"
      aria-atomic="true"
      data-testid="project-activity"
      data-phase={phase}
      className="my-2 flex items-start gap-2 text-sm leading-relaxed text-bolt-elements-textPrimary"
    >
      <span
        aria-hidden
        className={
          issue
            ? 'i-ph:warning-circle mt-1 shrink-0'
            : 'i-ph:circles-three mt-1 shrink-0 text-bolt-elements-item-contentAccent'
        }
      />
      <span>{copy[`assistantMessage.project.${phase}`]}</span>
    </div>
  );
}
