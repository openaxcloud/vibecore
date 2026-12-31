import type { ProjectIdeMemory } from '~/lib/persistence/projectIdeMemory';

/** Only the first desktop layout of a queued idea may opt out of the default files pane. */
export function initialIdeaPreview(
  { chat, ui }: ProjectIdeMemory,
  fresh: boolean,
  compact: boolean,
  explicit: boolean,
) {
  const pending = chat?.pendingPrompt;

  return Boolean(
    fresh &&
      !compact &&
      !explicit &&
      ui?.rightPanelOpen === undefined &&
      !ui?.rightPanelMode &&
      typeof pending?.prompt === 'string' &&
      pending.prompt.trim() &&
      pending.id &&
      pending.id === chat?.firstProjectIdea?.messageId,
  );
}

export function previewWaitingState({
  initialIdea,
  recovery,
  hasWebEntry,
  empty,
  scaffold,
}: {
  initialIdea: boolean;
  recovery: boolean;
  hasWebEntry: boolean;
  empty: boolean;
  scaffold: boolean;
}): boolean | 'initial' {
  if (hasWebEntry) {
    return false;
  }

  if (recovery && scaffold) {
    return true;
  }

  return initialIdea && (empty || scaffold) ? 'initial' : false;
}
