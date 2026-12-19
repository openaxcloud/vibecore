import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { buildApiApp } from '../app.js';
import { archiveFiles, GitCliProvider, LocalProjectStorage } from '../project-storage.js';
import { TestApiStore } from './test-api-store.js';

vi.mock('node:fs/promises', async (load) => {
  const actual = await load<typeof fs>();
  return { ...actual, rename: vi.fn(actual.rename) };
});

function gate() {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => { open = resolve; });
  return { open, promise };
}

it('serializes primary panel status with ZIP publication and reports a pending replacement', async () => {
  const root = await fs.mkdtemp(join(tmpdir(), 'panel-zip-'));
  vi.stubEnv('PROJECT_STORAGE_DIR', root);
  const git = new GitCliProvider();
  const store = new TestApiStore();
  const app = await buildApiApp({ store, gitProvider: git, projectStorage: new LocalProjectStorage() });
  const resume = gate();
  try {
    const auth = await app.inject({ method: 'POST', url: '/auth/register',
      payload: { email: 'panel@example.com', password: 'password123', name: 'Test', organizationName: 'Fixture' } });
    expect(auth.statusCode).toBe(201);
    const headers = { authorization: `Bearer ${auth.json().token}` };
    const id = 'panel-project';
    await store.createProject({ id, name: id, slug: id, organizationId: auth.json().organization.id });
    const zipUrl = `/projects/${id}/files/import/zip`;
    const status = () => app.inject({ method: 'GET', url: `/projects/${id}/git/status`, headers });
    async function save(paths: string[]) {
      const zip = await archiveFiles(paths.map((path) => ({ path, content: path })));
      return app.inject({ method: 'POST', url: zipUrl, headers,
        payload: { replaceExisting: true, zipBase64: zip.toString('base64') } });
    }

    expect((await save(['original.txt'])).statusCode).toBe(200);
    const original = (await status()).json().status.changedFiles;
    expect(original).toEqual(['original.txt']);
    const paused = gate();
    const actualRename = (await vi.importActual<typeof fs>('node:fs/promises')).rename;
    const realStatus = git.status.bind(git);
    let replacement: ReturnType<typeof save> | undefined;
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('VIBECORE_PROJECT_LOCK', 'enabled');
    vi.spyOn(git, 'status').mockImplementationOnce(async (...args) => {
      const locked = await fs.stat(join(root, '_locks', id + '.lock')).then(() => true, () => false);
      replacement = save(['a.txt', 'z.txt']);
      // On an unprotected implementation, exercise the real provider against the partial tree.
      if (!locked) await paused.promise;
      return realStatus(...args);
    });
    await vi.mocked(fs.rename).withImplementation(async (from, to) => {
      await actualRename(from, to);
      if (to === join(root, id, 'a.txt')) {
        paused.open();
        await resume.promise;
      }
    }, async () => {
      const first = await status();
      try {
        expect(first.statusCode).toBe(200);
        expect(first.json().status.changedFiles).toEqual(original);
        await paused.promise;
        const during = status().then((response) => response);
        resume.open();
        const completed = await during;
        expect(completed.statusCode).toBe(200);
        expect(completed.json().status.changedFiles.sort()).toEqual(['a.txt', 'z.txt']);
      } finally {
        resume.open();
        expect((await replacement)?.statusCode).toBe(200);
      }
    });
    expect((await status()).json().status.changedFiles.sort()).toEqual(['a.txt', 'z.txt']);
    await fs.mkdir(join(root, '_objects/zip-replacements', id));
    const ambiguous = await status();
    expect(ambiguous.statusCode).toBe(409);
  } finally {
    resume.open();
    await app.close();
    vi.unstubAllEnvs();
    await fs.rm(root, { recursive: true, force: true });
  }
});
