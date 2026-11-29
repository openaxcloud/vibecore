import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

for (const language of ['fr', 'en'] as const) {
  test(`signup identifies and focuses an already registered address (${language})`, async ({ page, baseURL }) => {
    const api = process.env.SAAS_API_URL ?? 'http://127.0.0.1:3001';

    for (const url of [api, baseURL ?? 'http://localhost:5173']) {
      expect(['127.0.0.1', 'localhost', '[::1]']).toContain(new URL(url).hostname);
    }

    const email = `signup-focus-${randomUUID()}@local.test`;
    const password = `Fixture!${randomUUID()}`;
    const created = await page.request.post(api + '/auth/register', { data: { email, password } });
    expect(created.ok()).toBe(true);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/register?lang=${language}`);

    const field = page.locator('input[name=email]');
    await field.fill(email);
    await page.locator('input[name=password]').fill(password);
    await page.locator('input[name=confirmPassword]').fill(password);
    await page.locator('button[type=submit]').press('Enter');
    await expect(field).toBeFocused();
    await expect(field).toHaveAttribute('aria-invalid', 'true');
    await expect(field).toHaveAttribute('aria-describedby', 'signup-email-error');
    await expect(page.locator('#signup-email-error')).toHaveText(await page.getByRole('alert').innerText());
    await expect(field).toBeInViewport();
  });
}
