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

for (const [locale, width] of [
  ['fr', 390],
  ['en', 1440],
] as const) {
  test(`homepage guards the draft length before opening the picker (${locale})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/?lang=' + locale);
    await expect(page.locator('html')).toHaveAttribute('data-ecode-hydrated', 'true');

    const idea = page.getByTestId('input-app-description');
    const submit = page.getByTestId('button-build-now');
    const picker = page.getByTestId('build-mode-selector-dialog');
    await expect(submit).toBeDisabled();
    await idea.fill(' \t\n\u00a0');
    await expect(submit).toBeDisabled();

    const full = 'Build a site ' + 'x'.repeat(7987);
    const oversized = full + '!';
    await idea.fill(oversized);
    await expect(submit).toBeDisabled();
    await expect(idea).toHaveAccessibleDescription(locale === 'fr' ? /8\s001.*8\s000/ : /8,001.*8,000/);
    await idea.press('Enter');
    await expect(picker).toBeHidden();
    await expect(idea).toHaveValue(oversized);
    await page.reload();
    await expect(idea).toHaveValue(oversized);
    await expect(submit).toBeDisabled();

    await idea.fill(full);
    await expect(idea).toHaveAccessibleDescription('');
    await expect(submit).toBeEnabled();
    await submit.click();
    await expect(picker).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(picker).toBeHidden();
    await expect(idea).toHaveValue(full);
    await idea.fill('A new');
    await idea.press('End');
    await idea.press('Shift+Enter');
    await idea.pressSequentially('site');
    await expect(idea).toHaveValue('A new\nsite');
    await expect(picker).toBeHidden();
    await idea.press('Enter');
    await expect(picker).toBeVisible();
  });
}
