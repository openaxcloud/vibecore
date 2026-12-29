import { expect, test } from '@playwright/test';

test('mobile Files keeps keyboard focus when project history replaces the startup shell', async ({ page, baseURL }) => {
  const api = process.env.SAAS_API_URL ?? 'http://127.0.0.1:3001';

  await page.setViewportSize({ width: 768, height: 1024 });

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
  await page.context().addCookies([
    { name: 'vc_session', value: token, url: baseURL!, httpOnly: true },
    { name: 'vibecore-lang', value: 'fr', url: baseURL! },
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

  const file = page.getByTestId('mobile-files-panel').getByRole('button', { name: 'README.md', exact: true });

  try {
    await page.goto(`/projects/${project.id}/ide?panel=files`, { waitUntil: 'commit' });
    await file.waitFor({ state: 'visible' });
    await expect.poll(() => waiting).toBe(true);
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
