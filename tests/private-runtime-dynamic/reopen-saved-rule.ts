import { randomUUID } from 'node:crypto';
import { expect, type Browser, type Page } from '@playwright/test';

export async function verifyReopenedRule(
  browser: Browser,
  project: string,
  account: { email: string; password: string },
  expected: string,
  afterVerification?: (page: Page) => Promise<void>,
) {
  const web = 'http://127.0.0.1:5173';
  const api = 'http://127.0.0.1:3001';
  const context = await browser.newContext({ locale: 'en-US', serviceWorkers: 'block' });
  try {
    const initial = await context.storageState();
    expect(initial.cookies.length).toBe(0);
    expect(initial.origins.length).toBe(0);
    await context.route('**/*', (route) =>
      [web, api].includes(new URL(route.request().url()).origin) ? route.continue() : route.abort(),
    );
    const page = await context.newPage();
    await page.goto(web + '/login?lang=en');
    await page.locator('[name=email]').fill(account.email);
    await page.locator('[name=password]').fill(account.password);
    await page
      .locator('form')
      .filter({ has: page.locator('[name=password]') })
      .locator('button[type=submit]')
      .click();
    await expect(page).toHaveURL((url) => url.origin === web && url.pathname === '/dashboard');
    expect((await context.cookies()).some((cookie) => cookie.name === 'vc_session')).toBe(true);

    const path = '/projects/' + project + '/ide';
    const document = await page.goto(web + path + '?panel=files');
    expect(document?.ok()).toBe(true);
    await page
      .locator('.bolt-file-tree-name:visible')
      .filter({ hasText: /^rule\.json$/ })
      .click();
    const pane = page.getByTestId('responsive-code-editor').filter({
      has: page.locator('.bolt-project-editor-toolbar-file').filter({ hasText: /^\/?rule\.json$/ }),
    });
    const editor = pane.locator('[data-editor-kind="monaco"] .view-lines:visible');
    await editor.click();
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: web });
    // The authoring tab pasted B earlier. A failed Copy must never pass from stale clipboard contents.
    const sentinel = randomUUID();
    await page.evaluate((text) => navigator.clipboard.writeText(text), sentinel);
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('ControlOrMeta+c');
    let copied: string = sentinel;
    await expect
      .poll(async () => {
        copied = await page.evaluate(() => navigator.clipboard.readText());
        return copied !== sentinel;
      })
      .toBe(true);
    expect(
      Buffer.from(copied).equals(Buffer.from(expected)),
      'Reopened Monaco contains the exact saved UTF-8 bytes',
    ).toBe(true);
    await afterVerification?.(page);
    return copied;
  } finally {
    await context.close();
  }
}
