import { expect, it } from 'vitest';
import { acceptance, completedFiles } from './contract';

it('requires opt-in, an actual prompt and a distinguishable interaction outcome', () => {
  const env = {
    VC_AUTHORIZED_LIVE_GENERATION: '1',
    VC_TRIAL_PROMPT: 'example input',
    VC_TRIAL_BUTTON: 'Example',
    VC_TRIAL_BEFORE: 'A',
    VC_TRIAL_AFTER: 'B',
  };
  expect(acceptance(env).button).toBe('Example');

  for (const key of Object.keys(env)) {
    expect(() => acceptance({ ...env, [key]: '' })).toThrow();
  }
  expect(() => acceptance({ ...env, VC_TRIAL_AFTER: 'A' })).toThrow();
});

it('requires terminal completion, model evidence on the turn, and new source', () => {
  const model = { type: 'modelOutput', evidence: 'text-delta', messageId: 'turn', model: 'test', provider: 'test' };
  const terminal = { type: 'streamTerminal', status: 'complete', fileActions: 1, messageId: 'turn' };
  const source = '0:' + JSON.stringify('<boltAction type="file" filePath="src/new.ts">export {};</boltAction>');
  const stream = (...events: object[]) => source + '\n8:' + JSON.stringify(events);
  expect([...completedFiles(stream(model, terminal), new Set())]).toEqual(['src/new.ts']);

  for (const invalid of [
    stream(model),
    stream(terminal),
    stream(model, { ...terminal, status: 'incomplete' }),
    stream({ ...model, messageId: 'other' }, terminal),
    stream(model, terminal) + '\n3:"failed"',
  ]) {
    expect(() => completedFiles(invalid, new Set())).toThrow();
  }
  expect(() => completedFiles(stream(model, terminal), new Set(['src/new.ts']))).toThrow();
});

it('requires a scheduled, running, ready pod before model use', async () => {
  const { placement, requirePlacement } = await import('./capacity');
  expect(placement('True||True|Running')).toBe('ready');
  expect(placement('False|Unschedulable||Pending')).toBe('unschedulable');
  expect(placement('True||False|Running')).toBe('pending');
  expect(placement('')).toBe('pending');
  await requirePlacement(async () => 'ready');
  await expect(requirePlacement(async () => 'pending', 0)).rejects.toThrow('pending');
  await expect(requirePlacement(async () => 'unschedulable')).rejects.toThrow('unschedulable');
  await expect(
    requirePlacement(async () => {
      throw new Error('sensitive-marker');
    }),
  ).rejects.toThrow(/before model request: unavailable$/);
});

it('uses the exact workspace badge only on the expected project IDE', async () => {
  const { displayedWorkspace } = await import('./capacity');
  const origin = 'http://localhost';
  const path = '/@trial/project';
  const read = (ids: (string | null)[], url = origin + path) => displayedWorkspace(url, origin, path, ids);

  expect(read(['workspace-a'], origin + path + '?panel=chat')).toBe('workspace-a');
  expect(read(['workspace-a'], origin + '/@trial/other')).toBeUndefined();
  expect(read(['workspace-a'], 'https://localhost' + path)).toBeUndefined();
  expect(read(['workspace-a', 'workspace-b'])).toBeUndefined();
  expect(read([null])).toBeUndefined();
  expect(read(['../other'])).toBeUndefined();
});

it('requires a project-relative source with one literal for the observable edit', async () => {
  const { editableSource } = await import('./contract');
  expect(editableSource('src/App.tsx', '<p>Saved</p>', 'Saved')).toBe(true);

  for (const path of ['../App.tsx', '/App.tsx', 'src//App.tsx']) {
    expect(editableSource(path, 'Saved', 'Saved')).toBe(false);
  }
  expect(editableSource('App.tsx', 'Saved Saved', 'Saved')).toBe(false);
  expect(editableSource('App.tsx', 'Different', 'Saved')).toBe(false);
});
