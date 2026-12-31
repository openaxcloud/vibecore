import assert from 'node:assert/strict';
import { test } from 'node:test';
import { initialIdeaPreview, previewWaitingState } from '../../app/components/chat/initial-idea-preview.ts';
import { previewRecoveryCopy } from '../../app/lib/i18n/catalogs/preview-recovery.ts';

const chat = { pendingPrompt: { id: 'one', prompt: 'A bakery' }, firstProjectIdea: { messageId: 'one' } };

test('only a new desktop idea opens with the files pane collapsed', () => {
  assert.equal(initialIdeaPreview({ chat }, true, false, false), true);
  assert.equal(initialIdeaPreview({ chat }, false, false, false), false);
  assert.equal(initialIdeaPreview({ chat }, true, true, false), false);
  assert.equal(initialIdeaPreview({ chat }, true, false, true), false);
  for (const ui of [{ rightPanelOpen: true }, { rightPanelOpen: false }, { rightPanelMode: 'preview-logs' }]) {
    assert.equal(initialIdeaPreview({ chat, ui }, true, false, false), false);
  }
});

test('empty projects, completed prompts and unrelated retries retain their layout', () => {
  for (const memory of [
    {},
    { chat: { ...chat, pendingPrompt: null } },
    { chat: { ...chat, pendingPrompt: { id: 'one', prompt: '  ' } } },
    { chat: { ...chat, firstProjectIdea: { messageId: 'older' } } },
  ]) {
    assert.equal(initialIdeaPreview(memory, true, false, false), false);
  }
});

test('the first preview points to Agent without suggesting a retry', () => {
  for (const language of ['fr', 'en']) {
    const copy = previewRecoveryCopy(language);
    assert.match(copy.initial, /Agent/);
    assert.notEqual(copy.initial, copy.awaitingFiles);
  }
});

test('a queued idea does not need a refused reply before showing the preview placeholder', () => {
  const idea = { initialIdea: true, recovery: false, hasWebEntry: false, empty: false, scaffold: true };
  assert.equal(previewWaitingState(idea), 'initial');
  assert.equal(previewWaitingState({ ...idea, empty: true, scaffold: false }), 'initial');
  assert.equal(previewWaitingState({ ...idea, recovery: true }), true);
  assert.equal(previewWaitingState({ ...idea, initialIdea: false }), false);
  assert.equal(previewWaitingState({ ...idea, scaffold: false }), false);
  assert.equal(previewWaitingState({ ...idea, hasWebEntry: true }), false);
});
