import { expect, test, type Page, type Route } from '@playwright/test';

async function createProject(page: Page, baseURL: string, language: string) {
  const api = process.env.SAAS_API_URL ?? 'http://127.0.0.1:3001';

  const registration = await page.request.post(`${api}/auth/register`, {
    data: { email: `prompt-${crypto.randomUUID()}@local.test`, password: 'Synthetic123!', name: 'Prompt QA' },
  });
  expect(registration.ok()).toBe(true);

  const { token, organization } = await registration.json();

  const creation = await page.request.post(`${api}/orgs/${organization.id}/projects`, {
    headers: { authorization: `Bearer ${token}` },
    data: { name: 'First idea' },
  });
  expect(creation.ok()).toBe(true);

  const { project } = await creation.json();
  await page.context().addCookies([
    { name: 'vc_session', value: token, url: baseURL, httpOnly: true },
    { name: 'vibecore-lang', value: language, url: baseURL },
  ]);
  await page.route('**/api/models*', (route) => route.fulfill({ json: { modelList: [] } }));

  return project;
}

function reply(route: Route) {
  return route.fulfill({
    headers: { 'content-type': 'text/plain', 'x-vercel-ai-data-stream': 'v1' },
    body: '0:"Local assistant reply"\nd:{"finishReason":"stop"}\n',
  });
}

for (const width of [390, 1440]) {
  for (const state of ['empty focused', 'typed prefix', 'left field'] as const) {
    test(`loading composer at ${width} before handoff: ${state}`, async ({ page, baseURL }) => {
      const earlyText = state === 'typed prefix';
      const project = await createProject(page, baseURL!, 'en');
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });

      let release!: () => void;

      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });

      let blocked = 0;
      let sends = 0;
      await page.route('**/api/projects/*/ide-state', async (route) => {
        if (route.request().method() === 'GET') {
          blocked++;
          await pending;
        }

        await route.continue();
      });
      await page.route('**/api/chat', async (route) => {
        sends++;
        await reply(route);
      });

      const ready = page.waitForResponse((r) => r.url().includes('/ai/conversations?limit=1') && r.ok());
      await page.goto(`/projects/${project.id}/ide?panel=agent`, { waitUntil: 'domcontentloaded' });

      const field = page.getByRole('textbox', { name: 'Agent prompt', exact: true }).filter({ visible: true }).first();
      const idea = 'A reading list';

      try {
        await expect.poll(() => blocked).toBeGreaterThan(0);
        await field.click();

        if (width === 390) {
          await page.setViewportSize({ width, height: 550 });
        }

        if (earlyText) {
          await page.keyboard.type('A reading');
        }

        await expect(field).toBeFocused();

        if (state === 'left field') {
          await page.keyboard.press('Tab');
          await expect(field).not.toBeFocused();
        }

        const original = await field.elementHandle();
        release();
        await ready;
        await expect.poll(() => original!.evaluate((e) => e.isConnected)).toBe(false);
        await expect(field).toHaveValue(earlyText ? 'A reading' : '');

        if (state === 'left field') {
          await expect(field).not.toBeFocused();
          await field.click();
        }

        await page.keyboard.type(earlyText ? ' list' : idea);
        await expect(field).toHaveValue(idea);
        await expect(field).toBeFocused();
        expect(sends).toBe(0);
        await page.keyboard.press('Enter');
        await expect(
          page.getByText('Local assistant reply', { exact: true }).filter({ visible: true }).first(),
        ).toBeVisible();
        expect(sends).toBe(1);
      } finally {
        release();
      }
    });
  }
}
