import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, it, vi } from 'vitest';
import { buildApiApp } from './app.js';
import { archiveFiles, filesFromZipBase64, LocalProjectStorage } from './project-storage.js';
import { TestApiStore } from './tests/test-api-store.js';

function tree(files: Array<{ path: string; content: string }>) {
  return files.map(({ path, content }) => ({ path, content })).sort((a, b) => a.path.localeCompare(b.path));
}

it('reopens an editor save on disk before any API rehydration', async () => {
  const root = await mkdtemp(join(tmpdir(), 'vc-static-reopen-'));
  vi.stubEnv('PROJECT_STORAGE_DIR', root);

  const store = new TestApiStore();
  const credentials = { email: 'static-reopen@example.com', password: 'synthetic-local-123' };
  const path = 'assets/style.css';
  const original = 'body { color: red; }\n';
  const content = 'body { color: tan; }\n';
  const index = { path: 'index.html', content: '<link rel="stylesheet" href="assets/style.css"><p>Été</p>\n' };
  const initial = [index, { path, content: original }];
  const expected = tree([index, { path, content }]);

  let app: Awaited<ReturnType<typeof buildApiApp>> | undefined;

  try {
    app = await buildApiApp({ store });

    const register = await app.inject({
      method: 'POST',
      url: '/auth/register',
      payload: { ...credentials, name: 'Fixture', organizationName: 'Static Test' },
    });
    expect(register.statusCode).toBeLessThan(300);

    const headers = { authorization: `Bearer ${register.json().token}` };

    const project = await app.inject({
      method: 'POST',
      url: `/orgs/${register.json().organization.id}/projects`,
      headers,
      payload: { name: 'Static fixture' },
    });
    expect(project.statusCode).toBeLessThan(300);

    const id: string = project.json().project.id;
    const url = `/projects/${id}/files/import/zip`;

    const seed = await app.inject({
      method: 'POST',
      url,
      headers,
      payload: { zipBase64: (await archiveFiles(initial)).toString('base64'), replaceExisting: true },
    });
    expect(seed.statusCode).toBe(200);

    const exportUrl = `/projects/${id}/export/zip`;
    const before = await app.inject({ method: 'GET', url: exportUrl, headers });
    expect(before.statusCode).toBe(200);

    const sourceVersion: number = before.json().manifestVersion;
    expect(tree(await filesFromZipBase64(before.json().archive.base64))).toEqual(tree(initial));

    const saved = await app.inject({
      method: 'POST',
      url,
      headers,
      payload: {
        editorSessionId: id,
        previousContents: { [path]: original },
        sourceVersion,
        zipBase64: (await archiveFiles([{ path, content }])).toString('base64'),
      },
    });
    expect(saved.statusCode).toBe(200);

    const version: number = saved.json().editorSave.version;
    expect(version).toBeGreaterThan(sourceVersion);
    await app.close();
    app = undefined;

    // A fresh process reads the checkout without access to the in-memory manifest.
    const { stdout } = await promisify(execFile)(process.execPath, [
      '-e',
      "process.stdout.write(require('node:fs').readFileSync(process.argv[1]))",
      join(root, id, path),
    ]);
    expect(stdout).toBe(content);

    const storage = new LocalProjectStorage();
    const disk = tree(await storage.listFiles(id));
    expect(disk).toEqual(expected);

    // Only the test store survives, including identity and manifest.
    app = await buildApiApp({ store, projectStorage: storage });

    const login = await app.inject({ method: 'POST', url: '/auth/login', payload: credentials });
    expect(login.statusCode).toBe(200);

    const after = await app.inject({
      method: 'GET',
      url: exportUrl,
      headers: { authorization: `Bearer ${login.json().token}` },
    });
    expect(after.statusCode).toBe(200);

    const reopened = tree(await filesFromZipBase64(after.json().archive.base64));
    expect(reopened).toEqual(expected);
    expect(after.json().manifestVersion).toBe(version);
    console.info(JSON.stringify({ sourceVersion, version, original, childRead: stdout, disk, reopened }));
  } finally {
    await app?.close();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});
