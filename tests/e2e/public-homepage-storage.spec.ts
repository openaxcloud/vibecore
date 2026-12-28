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
      await page.reload();
      await expect(page.locator('html')).toHaveAttribute('data-ecode-hydrated', 'true');
      await expect(idea).toHaveValue(blocked ? '' : 'A synthetic idea');
      await expect(idea).toBeEditable();
      expect(errors).toEqual([]);
    });
  }
}

test('homepage drafts stay in their own tab and a submitted draft is consumed', async ({ page, context }) => {
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-ecode-hydrated', 'true');

  const idea = page.getByTestId('input-app-description');
  await idea.fill('Synthetic first tab');

  const second = await context.newPage();
  await second.goto('/');
  await expect(second.locator('html')).toHaveAttribute('data-ecode-hydrated', 'true');

  const secondIdea = second.getByTestId('input-app-description');
  await expect(secondIdea).toHaveValue('');
  await secondIdea.fill('Synthetic second tab');
  await page.reload();
  await expect(idea).toHaveValue('Synthetic first tab');

  // An anonymous submission hands off to the login flow without creating a project.
  await page.getByTestId('button-build-now').click();
  await page.getByTestId('build-option-full-app').click();
  await page.waitForURL((url) => url.pathname === '/login');
  expect(await page.evaluate(() => sessionStorage.getItem('pendingAppDescription'))).toBe('Synthetic first tab');
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-ecode-hydrated', 'true');
  await expect(idea).toHaveValue('');
  await second.reload();
  await expect(secondIdea).toHaveValue('Synthetic second tab');
  await secondIdea.fill('');
  await second.reload();
  await expect(secondIdea).toHaveValue('');
});
