import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import JSZip from 'jszip';
import { expect, it, vi } from 'vitest';
import { buildApiApp } from '../app.js';
import { LocalProjectStorage } from '../project-storage.js';
import { TestApiStore } from './test-api-store.js';

vi.mock('node:fs/promises', async (load) => {
  const actual = await load<typeof fs>();
  return { ...actual, writeFile: vi.fn(actual.writeFile) };
});

it('keeps files absent from the manifest when ZIP replacement encounters a write error', async () => {
  const store = new TestApiStore();
  const root = await fs.mkdtemp(join(tmpdir(), 'zip-reimport-'));
  vi.stubEnv('PROJECT_STORAGE_DIR', root);
  const app = await buildApiApp({
    store,
    projectStorage: new LocalProjectStorage(),
    emailProvider: { async send() {} },
  });
  try {
    const registered = await app.inject({
      method: 'POST',
      url: '/auth/register',
      payload: { email: 'zip@example.invalid', password: 'password123', organizationName: 'Fixture' },
    });
    expect(registered.statusCode).toBe(201);
    const auth = registered.json();
    const id = 'zip-reimport';
    await store.createProject({ id, name: id, slug: id, organizationId: auth.organization.id });
    async function replace(text: string, binary: Buffer) {
      const archive = new JSZip().file('first.txt', text).file('second.bin', binary);
      return app.inject({
        method: 'POST',
        url: '/projects/' + id + '/files/import/zip',
        headers: { authorization: 'Bearer ' + auth.token },
        payload: { replaceExisting: true, zipBase64: await archive.generateAsync({ type: 'base64' }) },
      });
    }

    const text = 'Été A\r\n';
    const binary = Buffer.from([0, 255, 65]);
    expect((await replace(text, binary)).statusCode).toBe(200);
    const active = join(root, id);
    const diskOnly = Buffer.from([0, 19, 128, 255]);
    await fs.writeFile(join(active, 'existing.bin'), diskOnly);
    const before = await store.getProjectIdeState(id);
    expect(before?.state).toMatchObject({ files: { entries: expect.any(Array) } });
    const entries = (before!.state as { files: { entries: Array<{ path: string }> } }).files.entries;
    expect(entries.map((e) => e.path).sort()).toEqual(['first.txt', 'second.bin']);

    const actual = await vi.importActual<typeof fs>('node:fs/promises');
    let interrupted = false;
    await vi.mocked(fs.writeFile).withImplementation(
      async (path, data, options) => {
        if (!interrupted && basename(String(path)) === 'second.bin') {
          interrupted = true;
          throw Object.assign(new Error('Synthetic disk write failure'), { code: 'EIO' });
        }
        return actual.writeFile(path, data, options);
      },
      async () => {
        expect((await replace('Été B\r\n', Buffer.from([0, 255, 66]))).statusCode).toBe(500);
      },
    );

    expect(interrupted).toBe(true);
    expect(await store.getProjectIdeState(id)).toEqual(before);
    // Read the physical tree before any API listing can rehydrate it from the manifest.
    expect((await fs.readdir(active)).sort()).toEqual(['existing.bin', 'first.txt', 'second.bin']);
    expect(await fs.readFile(join(active, 'existing.bin'))).toEqual(diskOnly);
    expect(await fs.readFile(join(active, 'first.txt'))).toEqual(Buffer.from(text));
    expect(await fs.readFile(join(active, 'second.bin'))).toEqual(binary);
  } finally {
    await app.close();
    vi.unstubAllEnvs();
    await fs.rm(root, { recursive: true, force: true });
  }
});
