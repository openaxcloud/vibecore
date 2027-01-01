import { expect, test } from '@playwright/test';

/*
 * Run only with the local synthetic fixture and network guard documented in
 * docs/bugs/BUG-AGENT-NETWORK-NOTICE-001.md. No messages or credentials are submitted.
 */
for (const language of ['fr', 'en']) {
  for (const [width, height] of [
    [320, 640],
    [390, 844],
    [1440, 900],
    [667, 320],
  ]) {
    test(`Agent network feedback ${language} ${width}x${height}`, async ({ page, context, baseURL }, info) => {
      test.skip(!baseURL || new URL(baseURL).hostname !== '127.0.0.1' || process.env.SYNTHETIC_AGENT !== '1');

      const origin = new URL(baseURL!).origin;
      await page.setViewportSize({ width, height });
      await context.addCookies([
        { name: 'vc_session', value: 'synthetic-ui', url: origin },
        { name: 'vibecore-lang', value: language, url: origin },
      ]);
      await page.addInitScript(() => {
        if (window !== window.top) {
          return;
        }

        localStorage.setItem('ecode:user-area-tour:v1', JSON.stringify({ version: 1, status: 'dismissed', step: 0 }));
      });
      await context.routeWebSocket('**/*', (ws) => ws.close());
      await context.route('**/*', (route) => {
        const request = route.request();
        const url = new URL(request.url());

        if (url.origin !== origin || request.method() !== 'GET' || /^\/api\/(chat|models)/.test(url.pathname)) {
          return route.fulfill({ status: 503, json: { error: 'Synthetic failure' } });
        }

        if (url.pathname === '/api/check-env-key') {
          return route.fulfill({ status: 503, json: {} });
        }

        if (url.pathname.endsWith('/ide-state')) {
          return route.fulfill({ json: { ideState: { state: {}, version: 1 } } });
        }

        return route.continue();
      });
      await page.goto('/projects/synthetic-first/ide?panel=agent', { waitUntil: 'domcontentloaded' });

      const input = page.locator('.bolt-project-agent-composer textarea:visible').first();
      await expect(input).toBeVisible({ timeout: 30000 });

      const tools = page.locator('.bolt-chatbox-tools-menu-anchor button:visible').first();
      const settings = page.getByTestId('composer-tools-menu-settings');
      const manager = page.getByTestId('api-key-manager');
      await expect(manager.locator('[role="status"]')).toContainText(
        language === 'fr' ? 'Impossible de vérifier' : 'could not be verified',
      );
      await expect(tools).toBeEnabled();
      await expect(manager).toBeHidden();
      await tools.click({ timeout: 12000 });
      await settings.click({ timeout: 12000 });
      await expect(manager).toBeVisible();
      await expect(manager.getByRole('status')).toContainText(
        language === 'fr' ? 'Impossible de vérifier' : 'could not be verified',
      );
      await page.screenshot({ path: info.outputPath('configuration.png') });
      await expect.soft(tools).toBeInViewport({ ratio: 1, timeout: 750 });
      await expect.soft(input).toBeInViewport({ ratio: 1, timeout: 750 });
      await manager.locator('.bolt-api-key-manager-actions button').first().click();
      await expect(manager.locator('input')).toBeVisible();
      await manager.locator('.bolt-api-key-editor > button').last().click();
      await expect(manager.getByRole('status')).toBeVisible();
      await tools.click({ timeout: 12000 });
      await settings.click({ timeout: 12000 });
      await expect(manager).toBeHidden();
      await input.fill('Synthetic draft');

      const toast = page.locator('.Toastify__toast');

      const lost = toast.filter({
        hasText: language === 'fr' ? /Hors ligne|Connexion perdue/ : /Offline|Connection lost/,
      });

      const restored = toast.filter({ hasText: language === 'fr' ? 'Reconnecté' : 'Reconnected' });
      await context.setOffline(true);
      await expect(lost).toHaveCount(1);
      await page.evaluate(() => window.dispatchEvent(new Event('offline')));
      await page.waitForTimeout(500);
      await expect(lost).toHaveCount(1);
      await page.screenshot({ path: info.outputPath('offline.png') });
      await expect.soft(page.locator('.bolt-connection-status[data-online="false"]')).toHaveCount(0, { timeout: 300 });

      const notice = (await lost.boundingBox())!;
      const field = (await input.boundingBox())!;
      expect.soft(notice.y + notice.height <= field.y || notice.x + notice.width <= field.x).toBeTruthy();
      await context.setOffline(false);
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      await page.waitForTimeout(600);
      await expect.soft(restored).toHaveCount(1, { timeout: 500 });
      await context.setOffline(true);
      await expect(lost).toHaveCount(1);
      await expect(restored).toHaveCount(0, { timeout: 1000 });
      await expect(input).toHaveValue('Synthetic draft');
      await expect(lost).toContainText(language === 'fr' ? 'restent locales' : 'stay local');
      await context.setOffline(false);
      await expect(restored).toHaveCount(1);
      await expect(restored).toHaveCount(0, { timeout: 6000 });
    });
  }
}
