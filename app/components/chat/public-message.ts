import type { Message } from 'ai';

/*
 * Older SDK streams can carry private reasoning alongside public text and tool receipts.
 * Keep that metadata out of history, exported conversations and the next model request.
 */
export function publicMessage(message: Message): Message {
  if (message.role !== 'assistant') {
    return message;
  }

  const hasPrivateParts = message.parts?.some((part) => part.type === 'reasoning');

  if (message.reasoning === undefined && !hasPrivateParts) {
    return message;
  }

  const { reasoning: _reasoning, ...visible } = message;

  if (hasPrivateParts) {
    visible.parts = message.parts?.filter((part) => part.type !== 'reasoning');
  }

  return visible;
}
