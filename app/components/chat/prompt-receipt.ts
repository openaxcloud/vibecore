type Submission = {
  projectId: string;
  viewerId?: string;
  conversationId?: string;
  messageId: string;
  content: string;
  saved?: boolean;
};

type Row = { clientId: string; role: string; content: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// The route assigns server IDs and returns both arrays in request order.
export function acceptPromptReceipt<T extends Submission>(
  pending: { current: T | undefined },
  submitted: T,
  transcript: Row[],
  receipt: unknown,
  context: { projectId: string; viewerId: string; conversationId: string },
) {
  const { projectId, viewerId, conversationId } = context;
  const { messageId, content } = submitted;
  const index = transcript.findIndex((row) => row.clientId === messageId);

  if (
    pending.current !== submitted ||
    submitted.saved ||
    !projectId.trim() ||
    !viewerId.trim() ||
    !conversationId.trim() ||
    !messageId.trim() ||
    submitted.projectId !== projectId ||
    submitted.viewerId !== viewerId ||
    submitted.conversationId !== conversationId ||
    index < 0 ||
    transcript[index].role !== 'user' ||
    transcript[index].content !== content ||
    transcript.filter((row) => row.clientId === messageId).length !== 1 ||
    !isRecord(receipt) ||
    receipt.viewerId !== viewerId ||
    !isRecord(receipt.conversation) ||
    receipt.conversation.projectId !== projectId ||
    receipt.conversation.id !== conversationId ||
    !Array.isArray(receipt.messages) ||
    !Array.isArray(receipt.syncResults) ||
    receipt.messages.length !== transcript.length ||
    receipt.syncResults.length !== transcript.length
  ) {
    return undefined;
  }

  const ids = new Set<string>();

  for (const [position, request] of transcript.entries()) {
    const stored: unknown = receipt.messages[position];
    const result: unknown = receipt.syncResults[position];

    if (
      !isRecord(stored) ||
      !isRecord(result) ||
      typeof stored.id !== 'string' ||
      !stored.id.trim() ||
      ids.has(stored.id) ||
      result.id !== stored.id ||
      stored.conversationId !== conversationId ||
      stored.role !== request.role ||
      result.stale !== false ||
      stored.content !== request.content
    ) {
      return undefined;
    }

    ids.add(stored.id);
  }

  const acknowledged = { ...submitted, saved: true };
  pending.current = acknowledged;

  return { acknowledged, ack: { projectId, viewerId, conversationId, messageId, content } };
}
