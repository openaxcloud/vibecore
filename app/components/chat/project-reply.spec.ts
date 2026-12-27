import type { Message } from 'ai';
import { describe, expect, it } from 'vitest';
import { latestReplyNeedsRecovery, refusedRequest, refusedReplyIds } from './project-reply';
import { identifiantDeLane } from '~/lib/runtime/agent-lane-writes';

describe('recovery for the current conversation', () => {
  const failed = { type: 'agentLaneStream', kind: 'done', roleId: 'backend', status: 'failed' };
  const reply: Message = { id: 'a', role: 'assistant', content: 'Published.', annotations: [failed] };

  const terminal = {
    type: 'streamTerminal',
    status: 'error',
    finishReason: 'error',
    reason: 'provider-error',
    segments: 1,
    fileActions: 1,
    openActions: 0,
    openArtifacts: 0,
  };

  it('uses the verdict, never the generated text', () => {
    expect(latestReplyNeedsRecovery([reply])).toBe(true);
    expect(latestReplyNeedsRecovery([{ ...reply, annotations: [terminal] }])).toBe(true);
    expect(latestReplyNeedsRecovery([{ ...reply, annotations: [{ ...terminal, messageId: 'other' }] }])).toBe(false);
    expect(latestReplyNeedsRecovery([{ ...reply, annotations: [] }])).toBe(false);
  });
  it('leaves newer turns and a repaired lane alone', () => {
    expect(latestReplyNeedsRecovery([reply, { id: 'b', role: 'user', content: 'New project' }])).toBe(false);
    expect(latestReplyNeedsRecovery([reply, { ...reply, id: 'c', annotations: [] }])).toBe(false);
    expect(latestReplyNeedsRecovery([{ ...reply, annotations: [failed, { ...failed, status: 'complete' }] }])).toBe(
      false,
    );
  });
  it('keeps other failures and partial executions actionable', () => {
    expect(
      latestReplyNeedsRecovery([
        { ...reply, annotations: [failed, { ...failed, roleId: 'frontend', status: 'complete' }] },
      ]),
    ).toBe(true);
    expect(
      latestReplyNeedsRecovery([
        { ...reply, annotations: [{ type: 'agentExecution', results: [{ status: 'partial' }] }] },
      ]),
    ).toBe(true);
  });
});

it('binds refusal to its own message and recovers only the preceding visible request', () => {
  const ask: Message = { role: 'user', id: 'request', content: 'portfolio' };
  const reply: Message = { role: 'assistant', id: 'message', content: 'Published.' };

  const failed = refusedReplyIds([
    { messageId: identifiantDeLane('message', 'frontend'), status: 'failed' },
    { messageId: 'other', status: 'accepted' },
  ]);
  expect([...failed]).toEqual(['message']);
  expect(refusedRequest([ask, reply], failed)).toBe(ask);
  expect(refusedRequest([ask, { ...ask, id: 'context', annotations: ['hidden'] }, reply], failed)).toBe(ask);
  expect(refusedRequest([ask, reply, { ...ask, id: 'next' }], failed)).toBeUndefined();
  expect(refusedRequest([ask, { ...reply, id: 'other' }], failed)).toBeUndefined();
  expect(refusedRequest([reply], failed)).toBeUndefined();
});

it('recovers the whole original request only for a matching no-files build receipt', () => {
  const ask: Message = {
    role: 'user',
    id: 'ask',
    content: 'Describe my gallery. '.repeat(12) + 'Keep the final requirement.',
  };
  const receipt = {
    type: 'streamTerminal',
    messageId: 'answer',
    status: 'incomplete',
    reason: 'no-files',
    finishReason: 'stop',
    fileActions: 0,
    segments: 1,
    openActions: 0,
    openArtifacts: 0,
  };

  const reply: Message = { role: 'assistant', id: 'answer', content: 'Done', annotations: [receipt] };
  expect(refusedRequest([ask, reply], new Set())).toBe(ask);
  expect(refusedRequest([ask, reply, ask], new Set())).toBeUndefined();

  for (const mismatch of [{ messageId: 'old' }, { fileActions: 1 }, { reason: 'output-limit' }, { status: 'error' }]) {
    expect(refusedRequest([ask, { ...reply, annotations: [{ ...receipt, ...mismatch }] }], new Set())).toBeUndefined();
  }
});
