import { expect, it } from 'vitest';
import { acceptPromptReceipt } from './prompt-receipt';

const context = { projectId: 'p', viewerId: 'me', conversationId: 'c' };
const submitted = { ...context, messageId: 'u', content: 'same', saved: false };
const row = { id: 'server', conversationId: 'c', role: 'user', content: 'same' };
const transcript = [{ clientId: 'u', role: 'user', content: 'same' }];

const receipt = {
  viewerId: 'me',
  conversation: { projectId: 'p', id: 'c' },
  messages: [row],
  syncResults: [{ id: 'server', stale: false }],
};

it.each([
  { messages: [{ ...row, conversationId: undefined }] },
  { messages: [row, row] },
  { syncResults: [] },
  { syncResults: [{ id: 'server', stale: true }] },
  { viewerId: 'other' },
])('leaves the original submission eligible after %o', (change) => {
  const pending = { current: submitted };
  expect(acceptPromptReceipt(pending, submitted, transcript, { ...receipt, ...change }, context)).toBeUndefined();
  expect(pending.current).toBe(submitted);
  expect(pending.current.saved).toBe(false);
  expect(acceptPromptReceipt(pending, submitted, transcript, receipt, context)?.ack.messageId).toBe('u');
  expect(pending.current.saved).toBe(true);
  expect(acceptPromptReceipt(pending, submitted, transcript, receipt, context)).toBeUndefined();
});

it('ignores a late response after a new submission with the same text', async () => {
  const pending = { current: submitted };

  const late = Promise.resolve(receipt).then((value) =>
    acceptPromptReceipt(pending, submitted, transcript, value, context),
  );

  const later = { ...submitted, messageId: 'next' };
  pending.current = later;
  expect(await late).toBeUndefined();
  expect(pending.current).toBe(later);
});

it('does not acknowledge a changed revision or ambiguous client identity', () => {
  const pending = { current: submitted };
  const changed = [{ ...transcript[0], content: 'partial' }];
  const partial = { ...receipt, messages: [{ ...row, content: 'partial' }] };
  expect(acceptPromptReceipt(pending, submitted, changed, partial, context)).toBeUndefined();
  expect(acceptPromptReceipt(pending, submitted, [...transcript, ...transcript], receipt, context)).toBeUndefined();
  expect(pending.current).toBe(submitted);
});
