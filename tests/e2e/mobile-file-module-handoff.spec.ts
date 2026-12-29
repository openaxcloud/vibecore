import { expect, test } from '@playwright/test';

test('mobile Files keeps keyboard focus when the chat module loads before history', async ({ page, baseURL }) => {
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

  // Separate the Suspense fallback from Chat's history fallback.
  let loadChat!: () => void;
  let loadHistory!: () => void;

  const chat = new Promise<void>((resolve) => {
    loadChat = resolve;
  });
  const history = new Promise<void>((resolve) => {
    loadHistory = resolve;
  });

  let chatWaiting = false;
  let historyWaiting = false;
  await page.route(/\/Chat\.client(?:-[^/?]+\.js|\.tsx)(?:\?|$)/, async (route) => {
    chatWaiting = true;
    await chat;
    await route.continue();
  });
  await page.route(`**/api/projects/${project.id}/ide-state*`, async (route) => {
    if (route.request().method() === 'GET') {
      historyWaiting = true;
      await history;
    }

    await route.continue();
  });

  const file = page.getByTestId('mobile-files-panel').getByRole('button', { name: 'README.md', exact: true });

  try {
    await page.goto(`/projects/${project.id}/ide?panel=files`, { waitUntil: 'commit' });
    await file.waitFor({ state: 'visible' });
    await expect.poll(() => chatWaiting && historyWaiting).toBe(true);
    await file.focus();
    await expect(file).toBeFocused();

    const original = await file.elementHandle();

    if (!original) {
      throw new Error('Missing focused file in the route fallback');
    }

    loadChat();
    await original.waitForElementState('hidden');
    await expect(file).toBeFocused();
  } finally {
    loadChat();
    loadHistory();
  }
});
