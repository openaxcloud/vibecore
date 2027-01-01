import { expect, test, type Page, type Response } from '@playwright/test';
import JSZip from 'jszip';

async function openFilesWithHistoryPending(page: Page, baseURL: string, staleHistoryLocale?: 'fr' | 'en', width = 768) {
  const api = process.env.SAAS_API_URL ?? 'http://127.0.0.1:3001';

  await page.setViewportSize({ width, height: width === 768 ? 1024 : 900 });

  const registration = await page.request.post(`${api}/auth/register`, {
    data: { email: `handoff-${crypto.randomUUID()}@local.test`, password: crypto.randomUUID(), name: 'Focus QA' },
  });
  expect(registration.ok()).toBeTruthy();

  const { organization, token } = await registration.json();

  const created = await page.request.post(`${api}/orgs/${organization.id}/projects`, {
    headers: { authorization: `Bearer ${token}` },
    data: { name: 'File focus QA' },
  });
  expect(created.ok()).toBeTruthy();

  const { project } = await created.json();

  const headers = { authorization: `Bearer ${token}` };
  const root = `${api}/projects/${project.id}`;
  const statePath = `/api/projects/${project.id}/ide-state`;
  const writes: number[] = [];

  if (staleHistoryLocale) {
    const zip = new JSZip();
    zip.file('README.md', 'FIRST-CONTENT');
    zip.file('other.txt', 'SECOND-CONTENT');

    const imported = await page.request.post(`${root}/files/import/zip`, {
      headers,
      data: { zipBase64: await zip.generateAsync({ type: 'base64' }) },
    });
    expect(imported.ok()).toBeTruthy();

    const seeded = await page.request.put(`${root}/ide-state`, {
      headers,
      data: { state: { ui: { selectedFile: '/home/project/other.txt' } } },
    });
    expect(seeded.ok()).toBeTruthy();
  }

  await page.context().addCookies([
    { name: 'vc_session', value: token, url: baseURL, httpOnly: true },
    { name: 'vibecore-lang', value: staleHistoryLocale ?? 'fr', url: baseURL },
  ]);
  await page.route('**/api/models', (route) => route.fulfill({ json: { modelList: [] } }));

  // Keep the real history response pending until the keyboard user has selected the row.
  let release!: () => void;

  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });

  let waiting = false;
  let competing = false;

  page.on('response', (response) => {
    const request = response.request();

    if (request.method() === 'PUT' && new URL(response.url()).pathname === statePath && request.headers()['if-match']) {
      writes.push(response.status());
    }
  });

  await page.route(`**/api/projects/${project.id}/ide-state*`, async (route) => {
    if (route.request().method() === 'GET') {
      waiting = true;
      await gate;
    } else if (
      staleHistoryLocale &&
      !competing &&
      route.request().method() === 'PUT' &&
      route.request().headers()['if-match']
    ) {
      // Advance the real server version before the first conditional write reaches it.
      competing = true;

      const concurrent = await page.request.put(`${root}/ide-state`, {
        headers,
        data: { state: { ui: { selectedFile: '/home/project/other.txt' } } },
      });
      expect(concurrent.ok()).toBe(true);
    }

    await route.continue();
  });

  const file =
    width === 768
      ? page.getByTestId('mobile-files-panel').getByRole('button', { name: 'README.md', exact: true })
      : page.locator('.bolt-project-tab-main:visible').filter({ hasText: 'README.md' }).first();

  try {
    await page.goto(`/projects/${project.id}/ide?panel=files`, { waitUntil: 'commit' });
    await file.waitFor({ state: 'visible' });
    await expect.poll(() => waiting).toBe(true);

    return { file, release, writes, root, headers, projectId: project.id as string };
  } catch (error) {
    release();
    throw error;
  }
}

test('mobile Files keeps keyboard focus when project history replaces the startup shell', async ({ page, baseURL }) => {
  const { file, release } = await openFilesWithHistoryPending(page, baseURL!);

  try {
    await file.focus();
    await expect(file).toBeFocused();

    const original = await file.elementHandle();

    if (!original) {
      throw new Error('Missing focused file before history handoff');
    }

    release();
    await original.waitForElementState('hidden');
  } finally {
    release();
  }

  await expect(file).toBeFocused();

  // A locator press would focus the replacement itself and mask a lost handoff.
  await page.keyboard.press('Enter');
  await expect(page.locator('.cm-content:visible,.monaco-editor .view-lines:visible').first()).toBeVisible();
});

test('opening README during startup keeps the first editable node through keyboard input', async ({
  page,
  baseURL,
}) => {
  const { file, release } = await openFilesWithHistoryPending(page, baseURL!);

  try {
    await file.press('Enter');

    const editor = page.locator('.cm-content[contenteditable=true]:visible');
    await editor.press('Control+End', { timeout: 5_000 });

    const first = await editor.elementHandle();
    await page.keyboard.type(' keyboard-');

    const history = page.waitForResponse(
      (response) => response.request().method() === 'GET' && new URL(response.url()).pathname.endsWith('/ide-state'),
    );
    release();
    expect((await history).ok()).toBe(true);
    await page.keyboard.type('run-marker');
    await expect(editor).toContainText('keyboard-run-marker');
    await expect(editor).toBeFocused();
    expect(await first!.evaluate((node) => node === document.activeElement)).toBe(true);
  } finally {
    release();
  }
});

for (const width of [768, 1440]) {
  for (const language of ['fr', 'en'] as const) {
    test(`late history keeps both keyboard writes in README — ${language}, ${width}px`, async ({ page, baseURL }) => {
      const { file, release, writes, root, headers, projectId } = await openFilesWithHistoryPending(
        page,
        baseURL!,
        language,
        width,
      );

      const mobile = width === 768;

      const editor = page
        .locator(mobile ? '.cm-content[contenteditable=true]:visible' : '.monaco-editor .view-lines:visible')
        .first();

      const input = mobile ? editor : page.locator('.monaco-editor textarea.inputarea:visible').first();

      try {
        await file.press('Enter');
        await input.press('Control+End', { timeout: 5_000 });
        await page.keyboard.type(' keyboard-');
        await expect(editor).toHaveText('FIRST-CONTENT keyboard-');

        // Wait for application of the snapshot, not just reception of HTTP headers.
        await page.evaluate(() => {
          const host = window as Window & { __vibecoreStartupMark?: (phase: string) => void };
          const mark = host.__vibecoreStartupMark;

          host.__vibecoreStartupMark = (phase) => {
            mark?.(phase);

            if (phase === 'layout-restored') {
              performance.mark('selection-restored');
            }
          };
        });
        release();
        await page.waitForFunction(() => performance.getEntriesByName('selection-restored').length > 0);
        await page.keyboard.type('run-marker');
        await expect(input).toBeFocused();

        if (!mobile) {
          await expect(editor).toHaveText('FIRST-CONTENT keyboard-run-marker');
        } else {
          expect.soft(await editor.textContent()).toBe('FIRST-CONTENT keyboard-run-marker');
        }

        const saves: Response[] = [];
        page.on('response', (response) => {
          if (
            response.request().method() === 'POST' &&
            new URL(response.url()).pathname === `/api/projects/${projectId}/files/import/zip`
          ) {
            saves.push(response);
          }
        });
        await page.keyboard.press('Control+s');
        await expect.poll(() => writes.length).toBeGreaterThanOrEqual(2);
        expect(writes[0]).toBe(412);
        expect([200, 204]).toContain(writes[1]);

        // Keep the archive and both UI readbacks diagnostic even if the save never arrives.
        await expect
          .configure({ soft: true })
          .poll(() => saves.length, { message: 'Expected a project file save receipt' })
          .toBe(1);

        for (const receipt of saves) {
          expect(receipt.status()).toBe(200);

          const { editorSave } = await receipt.json();
          const { sourceVersion, editorSessionId, zipBase64 } = receipt.request().postDataJSON();
          expect(editorSave).toMatchObject({ projectId, sessionId: editorSessionId, path: 'README.md' });
          expect(editorSave.version).toBeGreaterThan(sourceVersion);

          const sent = await JSZip.loadAsync(zipBase64, { base64: true });
          expect(Object.keys(sent.files)).toEqual(['README.md']);
          expect(await sent.file('README.md')?.async('string')).toBe('FIRST-CONTENT keyboard-run-marker');
        }

        const exported = await page.request.get(`${root}/export/zip`, { headers });
        expect(exported.status()).toBe(200);

        const archive = await JSZip.loadAsync((await exported.json()).archive.base64, { base64: true });
        expect.soft(await archive.file('README.md')?.async('string')).toBe('FIRST-CONTENT keyboard-run-marker');
        expect.soft(await archive.file('other.txt')?.async('string')).toBe('SECOND-CONTENT');
      } finally {
        release();
      }

      for (const [name, content] of [
        [/^other\.txt/, 'SECOND-CONTENT'],
        [/^README\.md/, 'FIRST-CONTENT keyboard-run-marker'],
      ] as const) {
        if (mobile) {
          await page.goBack({ waitUntil: 'commit' });
          await page.getByTestId('mobile-files-panel').getByRole('button', { name }).press('Enter');
        } else {
          await page.locator('.bolt-file-tree-name:visible').filter({ hasText: name }).first().click();
        }

        await expect(editor).toContainText(content.split(' ')[0]);

        if (mobile) {
          expect.soft(await editor.textContent()).toBe(content);
        } else {
          // Monaco renders spaces as non-breaking spaces.
          expect(await editor.textContent().then((text) => text?.replaceAll('\u00a0', ' '))).toBe(content);
        }
      }
    });
  }
}
