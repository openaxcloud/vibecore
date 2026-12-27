import { ownRegistration, test } from './helpers/private-runtime-lease';
import { readFile } from 'node:fs/promises';
import { expect } from '@playwright/test';
import JSZip from 'jszip';

const API_BASE_URL =
  process.env.PLAYWRIGHT_API_URL ?? process.env.SAAS_API_URL ?? process.env.API_BASE_URL ?? 'http://127.0.0.1:3001';

async function authenticate(page: import('@playwright/test').Page) {
  const apiBaseUrl = API_BASE_URL;
  const appBaseUrl = process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:5173';
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;

  const response = await page.request.post(`${apiBaseUrl}/auth/register`, {
    data: {
      email: `critical-${suffix}@local.test`,
      password: 'Password123!',
      name: 'Critical E2E',
      organizationName: `Critical E2E ${suffix}`,
    },
  });

  expect(response.ok(), `Registration HTTP ${response.status()}`).toBeTruthy();

  const payload = (await response.json()) as { token: string; organization: { id: string } };
  ownRegistration(response, payload);

  await page.context().addCookies([
    {
      name: 'vc_session',
      value: payload.token,
      url: appBaseUrl,
      httpOnly: true,
      sameSite: 'Lax',
    },
  ]);

  return payload;
}

async function createZipBase64(files: Record<string, string>) {
  const zip = new JSZip();

  for (const [path, content] of Object.entries(files)) {
    zip.file(path, content);
  }

  return zip.generateAsync({ type: 'base64' });
}

test('critical path: preview iframe loads imported app content', { tag: '@runtime' }, async ({ page }) => {
  test.setTimeout(120_000);

  const auth = await test.step('authenticate', () => authenticate(page));

  const projectId = await test.step('create-project', async () => {
    const response = await page.request.post(`${API_BASE_URL}/orgs/${auth.organization.id}/projects`, {
      headers: { authorization: `Bearer ${auth.token}` },
      data: { name: 'Critical Preview Project' },
    });
    expect(response.ok()).toBeTruthy();
    return (await response.json()).project.id as string;
  });

  await test.step('import-zip', async () => {
    const zipBase64 = await createZipBase64({
      'index.html': '<!doctype html><html><body><main id="app">Critical preview iframe loaded</main></body></html>',
    });
    const response = await page.request.post(`${API_BASE_URL}/projects/${projectId}/files/import/zip`, {
      headers: { authorization: `Bearer ${auth.token}` },
      data: { zipBase64 },
    });
    expect(response.ok()).toBeTruthy();
  });

  await test.step('open-ide', () => page.goto(`/projects/${projectId}/ide`, { waitUntil: 'domcontentloaded' }));
  await test.step('workspace-running', () =>
    expect(page.locator('.bolt-project-statusbar-workspace').getByText('Running', { exact: true })).toBeVisible({
      timeout: 30_000,
    }),
  );
  await test.step('click-preview', () => {
    // The project name also appears in Rename and Spotlight. Match only the desktop or mobile tab.
    const desktop = page.getByRole('tablist').getByRole('button', { name: 'Preview', exact: true });
    const mobile = page.getByRole('button', { name: 'Switch to Preview tab', exact: true });

    return desktop.or(mobile).click();
  });
  await test.step('iframe-visible', () =>
    expect(page.locator('iframe[title="preview"]').first()).toBeVisible({ timeout: 90_000 }),
  );
  await test.step('iframe-content', () =>
    expect(page.frameLocator('iframe[title="preview"]').locator('#app')).toContainText(
      'Critical preview iframe loaded',
      { timeout: 90_000 },
    ),
  );
});

test('ZIP form and IDE project menu preserve file paths and exact bytes', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'Covers the desktop project menu.');
  await authenticate(page);

  const files = {
    'notes/été.txt': Buffer.from('Été à Montréal.\r\n', 'utf8'),
    'pixel.png': Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVQI12P8z8DAwMDAxMDAwMDAAAANHQEDK+mmyAAAAABJRU5ErkJggg==',
      'base64',
    ),
    'vide.txt': Buffer.alloc(0),
  };
  const input = new JSZip();

  for (const [path, bytes] of Object.entries(files)) {
    input.file(path, bytes);
  }

  await page.goto('/import-zip?lang=en');
  await page.locator('input[type=file][name=archive]').setInputFiles({
    name: 'fixture.zip',
    mimeType: 'application/zip',
    buffer: await input.generateAsync({ type: 'nodebuffer' }),
  });
  await page.getByLabel('Project name').fill('ZIP round trip');

  const submit = page.getByRole('button', { name: 'Import the zip archive' });
  await expect(submit).toBeEnabled();
  await submit.press('Enter');
  await page.waitForURL((url) => /^\/@[^/]+\/zip-round-trip$/.test(url.pathname));

  const menu = page.getByLabel(/^Project menu for ZIP round trip/);
  await expect(menu).toBeVisible();
  await menu.press('Enter');

  const exportButton = page.getByRole('button', { name: 'Export', exact: true });
  await expect(exportButton).toBeVisible();

  const [download] = await Promise.all([page.waitForEvent('download'), exportButton.press('Enter')]);
  const destination = testInfo.outputPath('project.zip');
  await download.saveAs(destination);

  const output = await JSZip.loadAsync(await readFile(destination));
  const paths = Object.keys(output.files).filter((path) => !output.files[path].dir);
  expect(paths.sort()).toEqual(Object.keys(files).sort());

  for (const [path, bytes] of Object.entries(files)) {
    expect(await output.file(path)!.async('nodebuffer'), path).toEqual(bytes);
  }
});
