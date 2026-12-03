import { expect, test } from '@playwright/test';

for (const width of [390, 1440]) {
  for (const language of ['en', 'fr']) {
    test(`first typed project prompt reports a service refusal — ${width}px ${language}`, async ({ page, baseURL }) => {
      const mobile = width === 390;
      const french = language === 'fr';
      await page.setViewportSize({ width, height: mobile ? 844 : 900 });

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
        { name: 'vc_session', value: token, url: baseURL!, httpOnly: true },
        { name: 'vibecore-lang', value: language, url: baseURL! },
      ]);
      await page.route('**/api/models*', (route) => route.fulfill({ json: { modelList: [] } }));

      let attempts = 0;
      let refuse!: () => void;

      const pending = new Promise<void>((resolve) => {
        refuse = resolve;
      });
      await page.route('**/api/chat', async (route) => {
        attempts++;
        await pending;
        await route.fulfill({
          status: 503,
          json: { message: 'Service unavailable', statusCode: 503, isRetryable: true },
        });
      });
      await page.goto(`/projects/${project.id}/ide`, { waitUntil: 'domcontentloaded' });

      if (mobile) {
        await page.getByTestId('mobile-bottom-navigation').getByTestId('tab-agent').click();
      }

      const composer = page
        .getByRole('textbox', { name: french ? 'Prompt de l’agent' : 'Agent prompt', exact: true })
        .filter({ visible: true })
        .first();

      const idea = french ? 'Je veux une liste de courses.' : 'I want a shopping list.';
      await composer.click();

      if (mobile) {
        await page.setViewportSize({ width, height: 550 });
      }

      try {
        await page.keyboard.type(idea);
        await expect(composer).toHaveValue(idea);

        const send = page.locator('.bolt-composer-send-button:visible').first();
        await expect(send).toBeEnabled();

        if (mobile) {
          await composer.press('Enter');
        } else {
          await send.click();
        }

        await expect(
          page.locator('.bolt-chat-message-row-user:visible').getByText(idea, { exact: true }),
        ).toBeVisible();
        await expect(
          page
            .getByRole('button', { name: french ? 'Arrêter la génération' : 'Stop generation', exact: true })
            .filter({ visible: true })
            .first(),
        ).toBeVisible();
      } finally {
        refuse();
      }

      const alert = page
        .getByRole('alert')
        .filter({ has: page.getByRole('button', { name: french ? 'Réessayer' : 'Try again' }) })
        .filter({ visible: true })
        .first();
      await expect(alert).toBeVisible();
      expect(attempts).toBe(1);
    });
  }
}
