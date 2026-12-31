import type { ToolInvocationUIPart } from '@ai-sdk/ui-utils';
import type { Message } from 'ai';
import type { FirstIdeaProvenance } from '~/lib/chat/first-idea-provenance';
import { persistedStreamTerminal } from '~/lib/runtime/stream-terminal';

export type ProjectAiToolCallResponse = {
  id?: string;
  name?: string;
  input?: unknown;
  output?: unknown;
  createdAt?: string;
};

export type ProjectAiMessageResponse = {
  firstIdeaProvenance?: FirstIdeaProvenance;
  id?: string;
  role?: string;
  content?: string;
  toolCalls?: ProjectAiToolCallResponse[];
  terminalReceipt?: unknown;
};

export type ProjectAiMessagesResponse = {
  messages?: ProjectAiMessageResponse[];
};

const persistedMessageRoles = new Set(['system', 'user', 'assistant', 'tool']);

function projectAiToolCallsToParts(
  toolCalls: ProjectAiToolCallResponse[] | undefined,
  messageId: string,
): ToolInvocationUIPart[] {
  if (!Array.isArray(toolCalls) || toolCalls.length === 0) {
    return [];
  }

  return toolCalls.map((toolCall, index) => {
    const toolName = typeof toolCall.name === 'string' && toolCall.name.trim() ? toolCall.name.trim() : 'tool';

    return {
      type: 'tool-invocation',
      toolInvocation: {
        state: 'result',
        toolCallId: toolCall.id || `${messageId}:tool:${index}`,
        toolName,
        args: toolCall.input ?? {},
        result: toolCall.output ?? null,
      },
    };
  });
}

// Keep provenance off the persisted messages and out of requests. Only a
// transcript read for a specific conversation can establish assistant ordinals.
const transcriptOwners = new WeakMap<Message[], { conversationId: string; rows: Pick<Message, 'id' | 'role'>[] }>();

export function checkpointConversationId(
  source: Message[] | null,
  displayed: Message[],
  activeId?: string,
): string | undefined {
  const owner = source && transcriptOwners.get(source);

  if (!activeId?.trim() || owner?.conversationId !== activeId || !displayed.length) {
    return undefined;
  }

  // The SDK may clone messages or reuse the same project cache after a clear.
  return owner.rows.length === displayed.length &&
    owner.rows.every((item, index) => item.id === displayed[index].id && item.role === displayed[index].role)
    ? activeId
    : undefined;
}

export function projectAiMessagesToChatMessages(
  messages: ProjectAiMessageResponse[] = [],
  conversationId?: string,
): Message[] {
  const transcript = messages
    .map((message, index) => {
      const role = String(message.role);

      if (!persistedMessageRoles.has(role)) {
        return undefined;
      }

      const id = message.id || `${role}:${index}`;
      const parts = projectAiToolCallsToParts(message.toolCalls, id);
      const terminal = role === 'assistant' ? persistedStreamTerminal([message.terminalReceipt], id) : undefined;

      return {
        id,
        role: role === 'tool' ? 'assistant' : role,
        ...(role === 'user' && message.firstIdeaProvenance !== undefined
          ? { firstIdeaProvenance: message.firstIdeaProvenance }
          : {}),
        content: message.content ?? '',
        ...(terminal ? { annotations: [terminal] } : {}),
        ...(parts.length > 0 ? { parts } : {}),
      } as Message;
    })
    .filter((message): message is Message => Boolean(message));

  // Missing IDs are synthesized above, and tool rows become assistants.
  // Neither transformation is safe evidence for ordinal matching.
  if (
    conversationId &&
    transcript.length === messages.length &&
    messages.every((item) => item.id?.trim() && item.role !== 'tool') &&
    new Set(transcript.map((item) => item.id)).size === transcript.length
  ) {
    transcriptOwners.set(transcript, { conversationId, rows: transcript.map(({ id, role }) => ({ id, role })) });
  }

  return transcript;
}

/**
 * Maximum number of automatic transcript-hydration retries before we give up and
 * surface a manual retry affordance. A cold/GC'd workspace can 502 a few times
 * before the agent pod is reachable, so a small bounded auto-retry recovers the
 * common transient case without spinning forever.
 */
export const MAX_TRANSCRIPT_HYDRATION_RETRIES = 3;

export type TranscriptHydrationRetryPlan = {
  shouldRetry: boolean;
  delayMs: number;
};

/**
 * Pure decision for whether a failed transcript hydration should be retried
 * automatically, and after what backoff delay. Exponential backoff capped so a
 * returning user is never left staring at a silently-empty chat panel.
 *
 * @param attempt - zero-based index of the attempt that just failed.
 */
export function planTranscriptHydrationRetry(attempt: number): TranscriptHydrationRetryPlan {
  if (!Number.isFinite(attempt) || attempt < 0 || attempt >= MAX_TRANSCRIPT_HYDRATION_RETRIES) {
    return { shouldRetry: false, delayMs: 0 };
  }

  const delayMs = Math.min(8000, 1000 * 2 ** attempt);

  return { shouldRetry: true, delayMs };
}
