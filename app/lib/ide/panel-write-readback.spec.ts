import { expect, it } from 'vitest';
import { confirmsPanelWrite } from './panel-write-readback';

const form = new FormData();
form.set('key', 'FIXTURE');
form.set('value', 'example');
form.set('scope', 'preview');
form.set('name', 'sample');

const base = { status: 'ok', project: { id: 'p1' } };

it('rejects missing, unrelated and failed reads even when the key is present', () => {
  const result = { ...base, panel: 'secrets', data: { secrets: [{ key: 'FIXTURE' }] } };

  for (const read of [
    undefined,
    { ...result, status: 'error' },
    { ...result, project: { id: 'p2' } },
    { ...result, panel: 'env' },
  ]) {
    expect(confirmsPanelWrite(read, 'p1', 'secrets', 'secrets', form)).toBe(false);
  }
  expect(confirmsPanelWrite(result, 'p1', 'secrets', 'secrets', form)).toBe(true);
});

it('checks the environment value and scope together', () => {
  const confirm = (scope: string, value: string) =>
    confirmsPanelWrite(
      { ...base, panel: 'env', data: { envVars: [{ key: 'FIXTURE', value, scope }] } },
      'p1',
      'env',
      'env',
      form,
    );

  expect(confirm('production', 'example')).toBe(false);
  expect(confirm('preview', 'old')).toBe(false);
  expect(confirm('preview', 'example')).toBe(true);
});

it('does not confuse a previous workflow of the same name with a new one', () => {
  const result = { ...base, panel: 'workflows', data: { workflowsState: { workflows: [{ id: 1, name: 'sample' }] } } };
  expect(confirmsPanelWrite(result, 'p1', 'workflows', 'workflows', form, result)).toBe(false);
  expect(confirmsPanelWrite(result, 'p1', 'workflows', 'workflows', form)).toBe(true);
});

it('requires a new deployment id in the selected workspace', () => {
  const result = {
    ...base,
    panel: 'deployments',
    data: { selectedWorkspaceId: 'w1', deployments: [{ id: 'release' }] },
  };

  const confirm = (workspace: string, id: string, previous?: typeof result) =>
    confirmsPanelWrite(result, 'p1', 'deployments', 'deployments', form, previous, id, workspace);

  expect(confirm('w1', 'release', result)).toBe(false);
  expect(confirm('w2', 'release')).toBe(false);
  expect(confirm('w1', 'other')).toBe(false);
  expect(confirm('w1', 'release')).toBe(true);
});

it('confirms the selected primary port only after a matching Ports or Terminal read', () => {
  const selection = new FormData();
  selection.set('intent', 'set-primary');
  selection.set('port', '4101');

  for (const source of ['ports', 'terminal']) {
    const result = { ...base, panel: source, data: { portsState: { primaryPort: 4101 } } };

    expect(confirmsPanelWrite(result, 'p1', source, 'ports', selection)).toBe(true);

    for (const read of [
      undefined,
      { ...result, status: 'error' },
      { ...result, project: { id: 'p2' } },
      { ...result, panel: 'env' },
      { ...result, data: {} },
      { ...result, data: { portsState: { primaryPort: 4102 } } },
    ]) {
      expect(confirmsPanelWrite(read, 'p1', source, 'ports', selection)).toBe(false);
    }
  }
});

it('confirms Env deletion only after a scoped readback from the correct project and panel', () => {
  const deletion = new FormData();
  deletion.set('intent', 'delete');
  deletion.set('key', 'FIXTURE');
  deletion.set('scope', 'preview');

  const row = { key: 'FIXTURE', scope: 'preview', value: 'sample' };

  for (const source of ['env', 'terminal']) {
    const read = { ...base, panel: source, data: { envVars: [row] } };

    const confirm = (snapshot: Parameters<typeof confirmsPanelWrite>[0]) =>
      confirmsPanelWrite(snapshot, 'p1', source, 'env', deletion);

    expect(confirm(undefined)).toBe(false);
    expect(confirm({ ...read, data: {} })).toBe(false);
    expect(confirm({ ...read, project: { id: 'other' }, data: { envVars: [] } })).toBe(false);
    expect(confirm({ ...read, panel: 'other', data: { envVars: [] } })).toBe(false);
    expect(confirm(read)).toBe(false);
    expect(confirm({ ...read, data: { envVars: [{ ...row, scope: 'production' }] } })).toBe(true);
    expect(confirm({ ...read, data: { envVars: [] } })).toBe(true);
    deletion.set('scope', 'production');
    expect(confirm({ ...read, data: { envVars: [{ key: row.key, value: row.value }] } })).toBe(false);
    deletion.set('scope', 'preview');
  }
});
