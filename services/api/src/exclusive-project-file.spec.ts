import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { buildApiApp, createExclusiveProjectFile } from './app.js';
import { TestApiStore } from './tests/test-api-store.js';

const projectId = 'synthetic-exclusive-create';
const file = { path: 'probe.txt', content: 'épreuve ☀\r\n' };
const peer = { ...file, content: 'peer' };
const manifest = (...entries: (typeof file)[]) => ({ files: { entries } });

async function fixture(state: unknown = manifest()) {
  const store = new TestApiStore();
  await store.upsertProjectIdeState({ projectId, state });

  const agent = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);

  const create = (blocked = false) =>
    createExclusiveProjectFile(store, projectId, file, undefined, async () => blocked, agent);

  const head = () => store.getProjectIdeState(projectId);

  return { store, create, agent, head };
}

it.each(['probe.txt', '/probe.txt', 'probe.txt/child'])(
  'protects durable %s even with an empty workspace',
  async (path) => {
    const { create, agent, head } = await fixture(manifest({ path, content: 'original' }));
    const before = await head();
    expect(await create()).toBe('occupied');
    expect(agent).not.toHaveBeenCalled();
    expect(await head()).toEqual(before);
  },
);

it.each([{}, { files: { entries: [null] } }])('fails closed on an unavailable manifest', async (state) => {
  const { create, agent } = await fixture(state);
  expect(await create()).toBe('unavailable');
  expect(agent).not.toHaveBeenCalled();
});

it('honors the checkpoint barrier and propagates agent errors without a manifest write', async () => {
  const { create, agent, head } = await fixture();
  expect(await create(true)).toBe('blocked');
  expect(agent).not.toHaveBeenCalled();

  const conflict = Object.assign(new Error('occupied'), { code: 'EEXIST' });
  agent.mockRejectedValueOnce(conflict);
  await expect(create()).rejects.toBe(conflict);
  expect((await head())?.version).toBe(1);
});

it('serializes same-project creates before the exclusive disk write', async () => {
  const { create, agent, head } = await fixture();
  const dir = await mkdtemp(join(tmpdir(), 'exclusive-project-'));
  const target = join(dir, file.path);

  try {
    agent.mockImplementation(() => writeFile(target, file.content, { flag: 'wx' }));
    expect(await Promise.all([create(), create()])).toEqual(['created', 'occupied']);
    expect(agent).toHaveBeenCalledTimes(1);
    expect(await readFile(target, 'utf8')).toBe(file.content);
    expect(await head()).toMatchObject({ version: 2, state: manifest(file) });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it.each([peer, file])('never replaces a concurrent entry on version retry, even for equal bytes %j', async (entry) => {
  const { store, create, agent, head } = await fixture();
  const save = store.upsertProjectIdeState.bind(store);
  vi.spyOn(store, 'upsertProjectIdeState').mockImplementationOnce(async (input) => {
    expect(input.expectedVersion).toBe(1);
    await save({ projectId, state: manifest(entry), expectedVersion: 1 });

    return save(input);
  });
  expect(await create()).toBe('applied-unconfirmed');
  expect(agent).toHaveBeenCalledTimes(1);
  expect(await head()).toMatchObject({ version: 2, state: manifest(entry) });
});

it('retries an unrelated version conflict without repeating the agent operation', async () => {
  const { store, create, agent, head } = await fixture();
  const other = { ...peer, path: 'other.txt' };
  const save = store.upsertProjectIdeState.bind(store);
  vi.spyOn(store, 'upsertProjectIdeState').mockImplementationOnce(async (input) => {
    await save({ projectId, state: manifest(other), expectedVersion: 1 });
    return save(input);
  });
  expect(await create()).toBe('created');
  expect(agent).toHaveBeenCalledTimes(1);
  expect(await head()).toMatchObject({ version: 3, state: manifest(other, file) });
});

it('reports partial persistence separately after an agent success', async () => {
  const { store, create, agent, head } = await fixture();
  vi.spyOn(store, 'upsertProjectIdeState').mockRejectedValueOnce(new Error('offline'));
  expect(await create()).toBe('applied-unconfirmed');
  expect(agent).toHaveBeenCalledTimes(1);
  expect((await head())?.version).toBe(1);
});

it('rejects an unauthenticated create before reading any manifest', async () => {
  const store = new TestApiStore();
  const api = await buildApiApp({ store });

  try {
    const read = vi.spyOn(store, 'getProjectIdeState');
    const result = await api.inject({ method: 'POST', url: '/api/runtime/workspaces/synthetic/files', payload: file });
    expect(result.statusCode).toBe(401);
    expect(read).not.toHaveBeenCalled();
  } finally {
    await api.close();
  }
});

it('does not recreate a manifest that disappears during agent creation', async () => {
  const { store, create, agent, head } = await fixture();
  agent.mockImplementationOnce(async () => {
    store.projectIdeStates.delete(projectId);
  });
  expect(await create()).toBe('applied-unconfirmed');
  expect(await head()).toBeUndefined();
});

it('keeps the declared encoding on durable creation', async () => {
  const { store, agent, head } = await fixture();
  const encoded = { path: 'folder/raw.bin', content: 'AP8=', encoding: 'base64' as const };
  expect(await createExclusiveProjectFile(store, projectId, encoded, undefined, async () => false, agent)).toBe(
    'created',
  );
  expect(await head()).toMatchObject({ state: manifest(encoded) });
});
