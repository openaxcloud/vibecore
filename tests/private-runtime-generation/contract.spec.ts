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
