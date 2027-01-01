import { chatDraftKey, readChatDraft } from '~/lib/persistence/chat-conflict-draft';

export type PromptAck = {
  projectId: string;
  viewerId: string;
  conversationId: string;
  messageId: string;
  content: string;
};

export type DraftPart = { text: string; id?: string; content?: string };

/*
 * Only the current document knows which parts came from a direct IDE receipt.
 * Never reconstruct this information from a restored string or retain React callbacks after unmount.
 */
const pending = new Map<string, DraftPart[]>();
const listeners = new Map<string, (value: string | null) => void>();

export function watchDraft(key: string, update: (value: string | null) => void) {
  listeners.set(key, update);

  return () => {
    if (listeners.get(key) === update) {
      listeners.delete(key);
    }
  };
}

export function formatDraft(parts: DraftPart[], omit?: string) {
  return parts
    .filter((part) => part.text && (!omit || part.id !== omit))
    .map((part) => part.text)
    .join('\n\n');
}

export function writeDraft(key: string, expected: string | null, value: string, parts?: DraftPart[]) {
  try {
    if ((sessionStorage.getItem(key) || null) !== expected) {
      return false;
    }

    if (value) {
      sessionStorage.setItem(key, value);
    } else {
      sessionStorage.removeItem(key);
    }
  } catch {
    return false;
  }

  if (value && parts?.some((part) => part.id)) {
    pending.set(key, parts);
  } else {
    pending.delete(key);
  }

  // sessionStorage does not emit a storage event in the document that wrote it.
  listeners.get(key)?.(value || null);

  return true;
}

export function reconcileRemountedDraft(key: string, ack: PromptAck) {
  const parts = pending.get(key);

  if (!parts || key !== chatDraftKey(ack.projectId, ack.viewerId, ack.conversationId)) {
    return;
  }

  const expected = formatDraft(parts);

  if (readChatDraft(key) !== expected) {
    pending.delete(key);
    return;
  }

  if (parts.some((part) => part.id === ack.messageId && part.content === ack.content)) {
    writeDraft(key, expected, formatDraft(parts, ack.messageId));
  }
}
