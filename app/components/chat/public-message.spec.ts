import type { Message } from 'ai';
import { expect, it } from 'vitest';
import { publicMessage } from './public-message';

it('keeps message identity, public text and action results while dropping only private SDK reasoning', () => {
  const visible: Message = {
    role: 'assistant',
    id: 'turn-A',
    content: 'Public 🌿',
    annotations: [{ type: 'receipt', status: 'failed' }],
    parts: [
      { type: 'text', text: 'Public 🌿' },
      {
        type: 'tool-invocation',
        toolInvocation: { state: 'result', toolName: 'list', toolCallId: '1', args: {}, result: [] },
      },
    ],
  };
  const old: Message = {
    ...visible,
    reasoning: 'SYNTHETIC_PRIVATE',
    parts: [{ type: 'reasoning', reasoning: 'SYNTHETIC_PRIVATE', details: [] }, ...visible.parts!],
  };
  expect(publicMessage(old)).toEqual(visible);
  expect(old.parts).toHaveLength(3);
  expect(publicMessage(visible)).toBe(visible);

  const user: Message = { role: 'user', content: 'Explain the word reasoning', id: 'user' };
  expect(publicMessage(user)).toBe(user);
});
