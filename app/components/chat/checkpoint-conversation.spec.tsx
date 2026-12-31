/** @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { cleanup, fireEvent, render, within } from '@testing-library/react';
import type { Message } from 'ai';
import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { FinDeTour } from './FinDeTour';
import { pointsDeRestaurationParMessage } from './fin-de-tour';
import { projectAiTranscriptMessages } from './project-ai-transcript-messages';
import { projectAiMessagesToChatMessages } from './projectAiTranscript';

afterEach(cleanup);

function snapshot(id: string, messageId: string, conversationId?: string, turnIndex?: number) {
  return { id, manifest: { checkpoint: { messageId, conversationId, turnIndex, commitMessage: id } } };
}

function assistant(id: string, content = id): Message {
  return { id, role: 'assistant', content };
}

it.each(['fr', 'en'])('never shifts a checkpoint after persistence omits an empty reply (%s)', (language) => {
  const original: Message[] = [
    { id: 'u1', role: 'user', content: '1' },
    assistant('empty', ''),
    assistant('c1'),
    { id: 'u2', role: 'user', content: '2' },
    assistant('c2'),
  ];
  const wire = projectAiTranscriptMessages(original);
  expect(wire.map((item) => item.clientId)).toEqual(['u1', 'c1', 'u2', 'c2']);

  const reloaded = projectAiMessagesToChatMessages(wire.map((item) => ({ ...item, id: 'srv-' + item.clientId })));
  const rollback = vi.fn();

  function rows(messages: Message[], snapshots: ReturnType<typeof snapshot>[], conversationId?: string) {
    const points = pointsDeRestaurationParMessage(snapshots, { messages, conversationId });

    return (
      <>
        {messages
          .filter((message) => message.role === 'assistant')
          .map(({ id }) => (
            <FinDeTour
              key={id}
              messageId={id}
              language={language}
              point={points.get(id) ?? null}
              statistiques={{ actions: 0, lignesLues: 0 }}
              onRollback={rollback}
            />
          ))}
      </>
    );
  }

  const a = snapshot('Sc1', 'c1', 'A', 1);
  const b = snapshot('Sc2', 'c2', 'A', 2);
  const ui = render(rows(reloaded, [a, b], 'A'));
  const noButton = () => expect(ui.queryByTestId('fin-de-tour-point')).toBeNull();
  const click = (messageId: string, snapshotId: string) => {
    expect(ui.getAllByTestId('fin-de-tour-point')).toHaveLength(1);
    const row = within(ui.getByTestId('fin-de-tour-' + messageId));
    fireEvent.click(row.getByTestId('fin-de-tour-point'));
    fireEvent.click(row.getByTestId('fin-de-tour-rollback'));
    expect(rollback).toHaveBeenLastCalledWith(expect.objectContaining({ snapshotId, messageId }));
    fireEvent.click(row.getByTestId('fin-de-tour-point'));
  };

  noButton();
  const mixed = [assistant('c1'), assistant('srv-c2')];
  ui.rerender(rows(mixed, [a, b], 'A'));
  click('c1', 'Sc1');
  ui.rerender(rows([], [a]));
  noButton();
  ui.rerender(rows(mixed, [a], 'B'));
  noButton();
  const other = snapshot('SB', 'c1', 'B', 1);
  ui.rerender(rows(mixed, [other, a], 'B'));
  click('c1', 'SB');
  ui.rerender(rows(mixed, [other, a]));
  noButton();
  ui.rerender(rows(mixed, [other, a], 'A'));
  click('c1', 'Sc1');
  ui.rerender(rows(mixed, [snapshot('legacy', 'srv-c2')]));
  click('srv-c2', 'legacy');
  expect(rollback).toHaveBeenCalledTimes(4);
});

it('rejects missing, conflicting and ambiguous direct associations', () => {
  const a = snapshot('S', 'c1', 'A');
  const legacy = snapshot('old', 'c1');
  const messages = [assistant('c1')];
  const select = (snapshots: (typeof a)[], conversationId?: string) =>
    pointsDeRestaurationParMessage(snapshots, { messages, conversationId });

  expect(select([a]).size).toBe(0);
  expect(select([a], 'B').size).toBe(0);
  expect(select([a, legacy], 'A').size).toBe(0);
  expect(select([legacy, a], 'B').size).toBe(0);
  expect(select([legacy, a]).size).toBe(0);
  expect(select([a, snapshot('S', 'c2', 'A')], 'A').size).toBe(0);
  expect(pointsDeRestaurationParMessage([{ ...a, conversationId: 'B' }], { messages, conversationId: 'A' }).size).toBe(
    0,
  );
  expect(select([a, snapshot('different', 'c1', 'A')], 'A').size).toBe(0);
  expect(select([snapshot('', 'c1')]).size).toBe(0);
  expect(select([snapshot('other', 'unseen')]).size).toBe(0);
  expect(select([legacy]).get('c1')?.snapshotId).toBe('old');
  messages.push(assistant('c1'));
  expect(select([legacy]).size).toBe(0);
});

it('keeps history navigation independent of ordinal pairing and archive metadata', () => {
  const source = (file: string) => readFileSync(new URL(file, import.meta.url).pathname, 'utf8');
  const base = source('./BaseChat.tsx');

  expect(source('./Chat.client.tsx')).toContain(
    'currentAiConversationId={projectIdeMode ? metadataAiConversationId : undefined}',
  );
  expect(base).not.toContain('setCurrentAiConversationId');
  expect(base).not.toContain('pairCheckpointsToSnapshots');
  expect(base).toContain('viewProjectCheckpoint(checkpoint)');
});
