import { expect, test } from '@playwright/test';

declare global {
  interface Window {
    __cataloguePhases: string[];
    __vibecoreStartupMark?: (phase: string) => void;
  }
}

const returnTo = '/@org-dzj1djmz/creez-un-tableau-de-bord-2?panel=preview';

// Network fault fixtures on the real local web bundle, not a production diagnosis.
for (const fault of ['normal', 'slow', 'pending', '503', 'json', 'shape'] as const) {
  for (const language of ['en', 'fr']) {
    test(`login catalogue ${fault} (${language}) preserves returnTo and hydration`, async ({ page, baseURL }) => {
      // 30s navigation + 15s bounded failure observation + 15s recovery.
      test.setTimeout(60_000);

      if (!baseURL || !['127.0.0.1', 'localhost'].includes(new URL(baseURL).hostname)) {
        throw new Error('Local login server required');
      }

      const origin = new URL(baseURL).origin;

      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('console', (message) => {
        if (message.type() === 'error' && /hydration (failed|mismatch)|minified react error/i.test(message.text())) {
          errors.push(message.text());
        }
      });

      let documents = 0;
      await page.context().route('**/*', (route) => {
        const request = route.request();

        if (new URL(request.url()).origin !== origin || request.method() !== 'GET') {
          return route.abort();
        }

        if (request.isNavigationRequest()) {
          documents++;
        }

        return route.continue();
      });

      await page.addInitScript(() => {
        window.__cataloguePhases = [];

        window.__vibecoreStartupMark = (phase) => {
          if (['entry-module-evaluated', 'catalogues-ready', 'hydrate-requested'].includes(phase)) {
            window.__cataloguePhases.push(phase);
          }
        };
        window.addEventListener('ecode:hydrated', () => window.__cataloguePhases.push('hydrated'));
      });

      const phases = () => page.evaluate(() => window.__cataloguePhases);

      let recovered = fault === 'normal';
      let release!: () => void;

      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });

      let requests = 0;
      await page.route(`${origin}/**/catalogue-${language}-public-*.json`, async (route) => {
        requests++;

        if (!recovered) {
          if (fault === 'slow' || fault === 'pending') {
            await pending;
          } else {
            await route.fulfill({
              status: fault === '503' ? 503 : 200,
              contentType: 'application/json',

              // Valid dictionary on 503 isolates HTTP rejection from parsing and schema failures.
              body: fault === '503' ? '{"key":"value"}' : fault === 'shape' ? '[]' : 'not valid JSON',
            });
            return;
          }
        }

        await route.continue();
      });

      try {
        await page.goto(`${baseURL}/login?lang=${language}&returnTo=${encodeURIComponent(returnTo)}`, {
          waitUntil: 'domcontentloaded',
          timeout: 30_000,
        });

        const recovery = page.locator('[data-ecode-startup-recovery]');

        if (fault === 'slow') {
          await expect.poll(phases).toEqual(['entry-module-evaluated']);
          await expect.poll(() => requests).toBeGreaterThan(0);
          await expect(page.locator('[data-ecode-boot-splash]')).toBeVisible();
          await expect(page.locator('input[type=email]')).toHaveCount(0);
          await expect(recovery).toBeHidden();
          recovered = true;
          release();
        } else if (fault !== 'normal') {
          await expect(recovery).toBeVisible({ timeout: 15_000 });
          await expect(recovery).toContainText(
            language === 'fr' ? 'Le chargement de cette page a échoué' : 'This page could not finish loading',
          );
          await expect(
            recovery.getByRole('heading', {
              name: language === 'fr' ? 'Le chargement de cette page a échoué' : 'This page could not finish loading',
              level: 2,
            }),
          ).toBeVisible();
          await expect(page.locator('input[type=email]')).toHaveCount(0);
          expect(errors).toEqual([]);

          const retry = recovery.getByRole('button', { name: language === 'fr' ? 'Réessayer' : 'Try again' });
          await expect(retry).toBeFocused();

          expect(await phases()).toEqual(['entry-module-evaluated']);
          expect(requests).toBeGreaterThan(0);
          expect(new URL(page.url()).searchParams.get('returnTo')).toBe(returnTo);

          const requestsBeforeRetry = requests;
          recovered = true;
          release();
          await retry.click();
          await expect.poll(() => requests).toBeGreaterThan(requestsBeforeRetry);
        }

        await expect(page.locator('input[type=email]')).toBeVisible({ timeout: 15_000 });
        await expect(page.locator('input[type=password]')).toBeVisible();
        await expect(page.locator('html')).toHaveAttribute('data-ecode-hydrated', 'true');
        await expect(page.locator('[data-ecode-boot-splash]')).toBeHidden();
        await expect(page.locator('a[href^="/register"]')).toHaveAttribute(
          'href',
          `/register?returnTo=${encodeURIComponent(returnTo)}`,
        );
        await page
          .getByRole('button', { name: language === 'fr' ? 'Afficher le mot de passe' : 'Show password', exact: true })
          .click();
        await expect(page.locator('input[name=password]')).toHaveAttribute('type', 'text');
        expect(await phases()).toEqual(['entry-module-evaluated', 'catalogues-ready', 'hydrate-requested', 'hydrated']);
        expect(documents).toBe(1);
        await expect(recovery).toBeHidden();
        await expect(page.locator('body')).not.toContainText('Unavailable');
        expect(new URL(page.url()).searchParams.get('returnTo')).toBe(returnTo);
        expect(await page.locator('html').getAttribute('lang')).toBe(language);
        expect(errors).toEqual([]);
        expect(requests).toBeGreaterThan(0);
      } finally {
        release();
      }
    });
  }
}
