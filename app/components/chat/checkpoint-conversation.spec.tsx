/** @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { cleanup, fireEvent, render } from '@testing-library/react';
import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { FinDeTour } from './FinDeTour';
import { pointsDeRestaurationParMessage } from './fin-de-tour';
import { checkpointConversationId, projectAiMessagesToChatMessages } from './projectAiTranscript';

afterEach(cleanup);

function transcript(id: string) {
  return projectAiMessagesToChatMessages([{ id: 'read-' + id, role: 'assistant' }], id);
}

function snapshot(id: string, conversationId?: string, messageId = 'client-' + id) {
  return {
    id,
    createdAt: '2026-09-01T10:00:00Z',
    manifest: { checkpoint: { messageId, conversationId, turnIndex: 0, commitMessage: id } },
  };
}

it('keeps the displayed checkpoint through clear, late A events, B and reopening A', () => {
  const a = transcript('A');
  const b = transcript('B');
  const rollback = vi.fn();
  const snapshots = [snapshot('a', 'A'), snapshot('b', 'B')];

  function row(source: typeof a | null, messages: typeof a, activeId?: string) {
    const conversationId = checkpointConversationId(source, messages, activeId);
    const points = pointsDeRestaurationParMessage(snapshots, {
      messages,
      conversationId,
      activeConversationId: activeId,
    });
    const messageId = messages[0]?.id;

    return messageId ? (
      <FinDeTour
        messageId={messageId}
        statistiques={{ actions: 0, lignesLues: 0 }}
        point={points.get(messageId) ?? null}
        language="en"
        onRollback={rollback}
      />
    ) : null;
  }

  const ui = render(row(a, a, 'A'));
  const clickCheckpoint = (id: string) => {
    fireEvent.click(ui.getByTestId('fin-de-tour-point'));
    fireEvent.click(ui.getByTestId('fin-de-tour-rollback'));
    expect(rollback).toHaveBeenLastCalledWith(expect.objectContaining({ snapshotId: id }));
    fireEvent.click(ui.getByTestId('fin-de-tour-point'));
  };

  clickCheckpoint('a');
  ui.rerender(row(null, []));
  expect(ui.queryByTestId('fin-de-tour-point')).toBeNull();
  snapshots.push(snapshot('late-a', 'A', b[0].id));
  ui.rerender(row(null, b, 'B'));
  expect(ui.queryByTestId('fin-de-tour-point')).toBeNull();
  ui.rerender(row(b, [...b], 'B'));
  clickCheckpoint('b');
  snapshots.pop();
  ui.rerender(row(a, b, 'A'));
  expect(ui.queryByTestId('fin-de-tour-point')).toBeNull();
  ui.rerender(row(a, a, 'A'));
  clickCheckpoint('a');
});

it('does not trust unowned, incomplete, reordered or ambiguous transcripts', () => {
  const a = transcript('A');

  expect(checkpointConversationId(a, a)).toBeUndefined();
  expect(checkpointConversationId(a, a, 'B')).toBeUndefined();
  expect(checkpointConversationId([...a], a, 'A')).toBeUndefined();

  for (const items of [[{ role: 'assistant' }], [{ role: 'tool', id: 'tool' }], [a[0], a[0]]]) {
    const messages = projectAiMessagesToChatMessages(items, 'A');

    expect(checkpointConversationId(messages, messages, 'A')).toBeUndefined();
  }

  const pair = projectAiMessagesToChatMessages([...a, ...transcript('B')], 'A');

  expect(checkpointConversationId(pair, [...pair].reverse(), 'A')).toBeUndefined();

  pair.reverse();
  expect(checkpointConversationId(pair, pair, 'A')).toBeUndefined();

  const id = a[0].id;
  const legacy = snapshot('old', undefined, id);
  const sameRank = [snapshot('x', 'A'), snapshot('y', 'A')];

  expect(pointsDeRestaurationParMessage(sameRank, { messages: a, conversationId: 'A' }).has(id)).toBe(false);

  const conflict = [snapshot('x', 'A', id), snapshot('y', 'B', id)];

  expect(pointsDeRestaurationParMessage([legacy], { messages: a }).get(id)?.snapshotId).toBe('old');
  expect(pointsDeRestaurationParMessage(conflict, { messages: a }).has(id)).toBe(false);
  expect(pointsDeRestaurationParMessage([legacy], { messages: [...a, ...a] }).has(id)).toBe(false);
});

it('wires the live transcript to BaseChat independently of the asynchronous archive read', () => {
  const source = (file: string) => readFileSync(new URL(file, import.meta.url).pathname, 'utf8');

  expect(source('./Chat.client.tsx')).toContain('currentAiConversationId={checkpointConversationId(');
  expect(source('./Chat.client.tsx')).toContain('setCheckpointSource(null)');
  expect(source('./BaseChat.tsx')).not.toContain('setCurrentAiConversationId');
});
