import type { IChatMetadata } from '~/lib/persistence/db';

export function emptyProjectThread(current: IChatMetadata | undefined) {
  const metadata = { ...current };
  delete metadata.aiConversationId;

  return { metadata, messages: [], clearMessages: true };
}

interface ConversationTarget {
  generation: number;
  operation: AbortController | null;
  id?: string;
}

/**
 * The first server id can arrive while a message is waiting. A reset can reuse
 * the same empty conversation creation, but must never inherit its waiting turn.
 */
export async function dispatchAfterCreation<T>(
  target: () => ConversationTarget,
  create: () => Promise<string | undefined>,
  dispatch: () => Promise<T>,
) {
  const before = target();

  if (!before.operation || before.operation.signal.aborted) {
    return undefined;
  }

  const id = await create();
  const active = target();

  if (
    before.operation.signal.aborted ||
    before.operation !== active.operation ||
    before.generation !== active.generation ||
    (before.id !== undefined && before.id !== active.id) ||
    (id ?? before.id) !== active.id
  ) {
    // Keep the caller from clearing the new draft or its modified files.
    before.operation.abort();
    return undefined;
  }

  return dispatch();
}
