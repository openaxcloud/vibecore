import { expect, test } from '@playwright/test';

for (const width of [390, 1440]) {
  for (const blocked of [false, true]) {
    test(`anonymous homepage at ${width}px with storage ${blocked ? 'blocked' : 'available'}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });

      if (blocked) {
        await page.addInitScript(() => {
          for (const name of ['localStorage', 'sessionStorage', 'indexedDB', 'caches']) {
            Object.defineProperty(window, name, {
              get() {
                throw new DOMException(`${name} unavailable`, 'SecurityError');
              },
            });
          }

          Object.defineProperty(document, 'cookie', { get: () => '', set: () => undefined });
        });
      }

      const errors: string[] = [];

      let navigations = 0;
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('request', (request) => {
        if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
          navigations++;
        }
      });

      const response = await page.goto('/', { waitUntil: 'domcontentloaded' });
      expect(response?.status()).toBe(200);
      await expect(page.getByTestId('heading-hero')).toBeVisible();
      await expect(page.locator('html')).toHaveAttribute('data-ecode-hydrated', 'true');

      const idea = page.getByTestId('input-app-description');
      await idea.fill('A synthetic idea');
      await page.getByTestId('button-build-now').click();

      const picker = page.getByTestId('build-mode-selector-dialog');
      await expect(picker).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(picker).toBeHidden();
      await expect(idea).toHaveValue('A synthetic idea');
      expect(navigations).toBe(1);
      expect(errors).toEqual([]);
    });
  }
}
