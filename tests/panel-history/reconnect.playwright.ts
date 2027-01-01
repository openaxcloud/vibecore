import { expect, test } from '@playwright/test';

for (const locale of ['fr-FR', 'en-US']) {
  test.describe(locale, () => {
    test.use({ locale, isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } });

    test('reconnect waits for the current project and keeps the draft', async ({ context, page, baseURL }) => {
      const origin = new URL(baseURL!).origin;
      const french = locale === 'fr-FR';
      const probe = '/api/projects/beta/connectivity';

      let blocked = false;
      let attempts = 0;

      await context.addCookies([{ name: 'vc_session', value: 'synthetic-local-only', url: origin }]);
      await context.routeWebSocket('**/*', (socket) => socket.close());
      await context.route('**/*', (route) => {
        const request = route.request();
        const url = new URL(request.url());

        if (
          url.origin !== origin ||
          request.method() !== 'GET' ||
          /^\/api\/(models|configured-providers|ai)\b|\/collaboration-ws$/.test(url.pathname)
        ) {
          return route.abort();
        }

        if (blocked && url.pathname.startsWith('/api/')) {
          if (url.pathname === probe) {
            attempts++;

            if (attempts === 2) {
              return route.fulfill({ json: { projectId: 'alpha' } });
            }
          }

          return route.abort();
        }

        return route.continue();
      });

      /*
       * Wait for the lazy chat client to request its history before cutting the
       * network. Interrupting its initial script download can unload the document.
       */
      const history = page.waitForResponse(
        (response) =>
          response.url() === origin + '/api/projects/beta/ide-state' && response.request().method() === 'GET',
      );

      await page.goto('/@atelier/beta?panel=agent');
      expect((await history).ok()).toBe(true);

      const input = page.getByTestId('ide-agent-composer').locator('textarea:visible').first();
      const status = page.locator('.bolt-connection-status');
      const warning = page.getByText(french ? /Connexion perdue/ : /Connection lost/).first();
      const success = page.locator('.Toastify__toast--success');
      const draft = 'Brouillon local ' + locale;

      await input.fill(draft);
      await expect
        .poll(() => page.evaluate(() => sessionStorage.getItem('ecode:composer-draft:["beta","ui"]')))
        .toBe(draft);
      await context.setOffline(true);
      await expect(warning).toBeVisible();
      await expect(status).toHaveAttribute('data-online', 'false');

      // Catch even a transient success that disappears during the retry delays.
      const premature = await page.evaluateHandle(() => {
        let seen = false;

        const observer = new MutationObserver(() => {
          seen ||= !!document.querySelector('.Toastify__toast--success, .bolt-connection-status[data-online=true]');
        });

        observer.observe(document.body, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['data-online', 'class'],
        });

        return () => {
          observer.disconnect();
          return seen;
        };
      });

      blocked = true;
      await context.setOffline(false);
      await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(true);
      await input.fill(draft + ' +');
      await expect(status).toHaveAttribute('data-online', 'false', { timeout: 800 });
      await expect.poll(() => attempts).toBeGreaterThanOrEqual(3);
      await expect(warning).toBeVisible();
      await expect(success).toHaveCount(0);
      await expect(status).toHaveAttribute('data-online', 'false');
      await expect(input).toHaveValue(draft + ' +');

      expect(await premature.evaluate((finish) => finish())).toBe(false);

      const response = page.waitForResponse(origin + probe);
      blocked = false;
      expect(await (await response).json()).toEqual({ projectId: 'beta' });
      await expect(success).toHaveText(french ? 'Projet de nouveau accessible' : 'Project available again');
      await expect(warning).toBeHidden();
      await expect(status).toHaveAttribute('data-online', 'true');
      await expect(input).toHaveValue(draft + ' +');
      await page.reload();
      await expect(input).toHaveValue(draft + ' +');
    });
  });
}
