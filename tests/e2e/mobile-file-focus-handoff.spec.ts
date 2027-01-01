import { expect, test, type Page } from '@playwright/test';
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

  if (staleHistoryLocale) {
    const headers = { authorization: `Bearer ${token}` };
    const root = `${api}/projects/${project.id}`;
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
  await page.route(`**/api/projects/${project.id}/ide-state*`, async (route) => {
    if (route.request().method() === 'GET') {
      waiting = true;
      await gate;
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

    return { file, release };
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
      const { file, release } = await openFilesWithHistoryPending(page, baseURL!, language, width);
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
          return;
        }

        expect.soft(await editor.textContent()).toBe('FIRST-CONTENT keyboard-run-marker');
      } finally {
        release();
      }

      for (const [name, content] of [
        [/^other\.txt/, 'SECOND-CONTENT'],
        [/^README\.md/, 'FIRST-CONTENT keyboard-run-marker'],
      ] as const) {
        await page.goBack({ waitUntil: 'commit' });
        await page.getByTestId('mobile-files-panel').getByRole('button', { name }).press('Enter');
        await expect(editor).toContainText(content.split(' ')[0]);
        expect.soft(await editor.textContent()).toBe(content);
      }
    });
  }
}
