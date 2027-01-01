import { expect, test, type Locator, type Page } from '@playwright/test';
import JSZip from 'jszip';

const apiBase = process.env.SAAS_API_URL ?? process.env.API_BASE_URL ?? 'http://127.0.0.1:3001';
const appBase = process.env.PLAYWRIGHT_BASE_URL ?? 'http://127.0.0.1:5173';

test.use({ viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false });

async function importPreviewProject(page: Page, html: string, readme: boolean) {
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;

  const registration = await page.request.post(`${apiBase}/auth/register`, {
    data: {
      email: `preview-toolbar-${suffix}@local.test`,
      password: 'Password123!',
      name: 'Preview toolbar audit',
      organizationName: `Preview toolbar ${suffix}`,
    },
  });
  expect(registration.ok()).toBeTruthy();

  const auth = await registration.json();
  const headers = { authorization: `Bearer ${auth.token}` };

  const creation = await page.request.post(`${apiBase}/orgs/${auth.organization.id}/projects`, {
    headers,
    data: { name: 'Preview toolbar audit' },
  });
  expect(creation.ok()).toBeTruthy();

  const projectId = (await creation.json()).project.id as string;
  const archive = new JSZip();
  archive.file('index.html', html);

  if (readme) {
    archive.file('README.md', '# Preview toolbar audit\n');
  }

  const imported = await page.request.post(`${apiBase}/projects/${projectId}/files/import/zip`, {
    headers,
    data: { zipBase64: await archive.generateAsync({ type: 'base64' }), ...(!readme ? { replaceExisting: true } : {}) },
  });
  expect(imported.ok()).toBeTruthy();

  await page.context().addCookies([
    { name: 'vc_session', value: auth.token, url: appBase, httpOnly: true, sameSite: 'Lax' },
    { name: 'ecode_theme', value: 'dark', url: appBase, sameSite: 'Lax' },
  ]);

  return projectId;
}

async function openPreviewWithLibrary(page: Page) {
  const projectId = await importPreviewProject(
    page,
    '<!doctype html><title>Toolbar audit</title><h1>Toolbar audit</h1>',
    true,
  );
  await page.goto(`/projects/${projectId}/ide?panel=preview`, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.bolt-project-webview-toolbar')).toBeVisible();
  await expect(
    page
      .frameLocator('[data-testid="preview-iframe"]')
      .first()
      .getByRole('heading', { name: 'Toolbar audit', exact: true }),
  ).toBeVisible();

  await page.goto(`/projects/${projectId}/ide?panel=files`, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.bolt-project-file-tree')).toBeVisible();
  await expect(
    page
      .frameLocator('[data-testid="preview-iframe"]')
      .first()
      .getByRole('heading', { name: 'Toolbar audit', exact: true }),
  ).toBeVisible();
}

async function clippedControls(toolbar: Locator) {
  return toolbar.evaluate((element) => {
    const bounds = element.getBoundingClientRect();

    return [...element.querySelectorAll('button, input, select')]
      .filter((control) => {
        const rect = control.getBoundingClientRect();

        return (
          rect.width > 0 &&
          rect.height > 0 &&
          (rect.left < Math.max(0, bounds.left) - 1 ||
            rect.right > Math.min(window.innerWidth, bounds.right) + 1 ||
            rect.top < Math.max(0, bounds.top) - 1 ||
            rect.bottom > Math.min(window.innerHeight, bounds.bottom) + 1)
        );
      })
      .map((control) => control.getAttribute('aria-label') ?? control.getAttribute('title') ?? control.textContent);
  });
}

async function checkWindowMenuFocus(page: Page, menu: Locator, frame: Locator) {
  // Determine the expected action from the loaded fixture, independently of the buttons.
  const mode = await frame.evaluate((element: HTMLIFrameElement) => {
    if (element.hasAttribute('srcdoc')) {
      return 'static';
    }

    const location = element.contentDocument?.location;

    return location && location.origin === window.location.origin ? 'readable' : 'unreadable';
  });

  const newTab = menu.getByRole('button', { name: 'New tab', exact: true });
  const openWindow = menu.getByRole('button', { name: 'Window', exact: true });
  const deviceFrame = menu.getByRole('button', { name: 'Show device frame', exact: true });

  if (mode === 'static') {
    await expect(openWindow).toBeDisabled();
    await expect(menu.locator('.bolt-preview-window-size:disabled')).toHaveCount(12);

    for (const name of ['Back', 'Forward']) {
      await expect(
        page.locator('.bolt-project-webview-toolbar').getByRole('button', { name, exact: true }),
      ).toBeDisabled();
    }
  } else {
    await expect(openWindow).toBeEnabled();
    await expect(menu.locator('.bolt-preview-window-size:enabled')).toHaveCount(12);
  }

  if (mode !== 'readable') {
    await expect(newTab).toBeDisabled();
  }

  const expected = mode === 'static' ? deviceFrame : mode === 'readable' ? newTab : openWindow;
  await expect(expected).toBeEnabled();
  await page.keyboard.press('Tab');
  await expect(menu).toBeVisible();
  await expect(expected).toBeFocused();
}

test('desktop Webview keeps commands visible beside Library and after resizing', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  await openPreviewWithLibrary(page);

  const toolbar = page.locator('.bolt-project-webview-toolbar');

  // At 1199px the IDE switches to the tablet shell with a separate preview panel.
  for (const width of [1440, 1200, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(page.locator('.bolt-responsive-ide-desktop')).toBeVisible();
    await expect(toolbar).toBeVisible();
    await expect(toolbar.locator('.bolt-preview-url-text')).toBeHidden();
    await expect(toolbar.locator('.bolt-preview-addressbar input')).toBeVisible();
    await expect.poll(() => clippedControls(toolbar)).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath(`preview-toolbar-${width}.png`) });
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  await expect.poll(() => clippedControls(toolbar)).toEqual([]);

  /*
   * A real pointer click must reach the visible button, without Playwright
   * scrolling a clipped ancestor to expose an initially hidden command.
   */
  const logs = toolbar.getByRole('button', { name: 'Webview logs', exact: true });
  const bounds = await logs.boundingBox();
  expect(bounds).not.toBeNull();
  await page.mouse.click(bounds!.x + bounds!.width / 2, bounds!.y + bounds!.height / 2);
  await expect(page.locator('.bolt-preview-logs-panel')).toBeVisible();
  await page.locator('.bolt-preview-logs-close').click();
  await expect(page.locator('.bolt-preview-logs-panel')).toBeHidden();

  await toolbar.getByRole('button', { name: 'Open integrated preview DevTools', exact: true }).click();

  const devTools = page.locator('.bolt-preview-devtools-panel');
  await expect(devTools).toBeVisible();
  await devTools.locator('button[aria-label]').last().click();
  await expect(devTools).toBeHidden();

  const windowOptions = toolbar.getByRole('button', { name: 'Preview window options', exact: true });
  const menu = page.locator('.bolt-preview-window-menu');
  await windowOptions.click();
  await expect(menu).toBeVisible();

  const frame = page.getByTestId('preview-iframe').first();
  await checkWindowMenuFocus(page, menu, frame);
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(windowOptions).toBeFocused();

  await windowOptions.click();
  await expect(menu).toBeVisible();
  await expect(windowOptions).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(menu).toBeHidden();
  await expect(logs).toBeFocused();

  await windowOptions.click();
  await expect(menu).toBeVisible();
  await page.mouse.click(80, 500);
  await expect(menu).toBeHidden();

  await windowOptions.click();
  await expect(menu).toBeVisible();

  const frameBounds = await frame.boundingBox();
  expect(frameBounds).not.toBeNull();
  await page.mouse.click(frameBounds!.x + 20, frameBounds!.y + frameBounds!.height - 20);
  await expect(menu).toBeHidden();
  await expect(
    page
      .frameLocator('[data-testid="preview-iframe"]')
      .first()
      .getByRole('heading', { name: 'Toolbar audit', exact: true }),
  ).toBeVisible();
});

const standalone =
  '<!doctype html><title>Counter</title><button onclick="this.textContent=String(Number(this.textContent)+1)">0</button>';

test('single HTML opens an interactive preview on desktop and yields to the editor', async ({ page }) => {
  const id = await importPreviewProject(page, standalone, false);
  await page.goto(`/projects/${id}/ide`);

  const counter = page.frameLocator('[data-testid="preview-iframe"]:visible').getByRole('button');
  await expect(counter).toHaveText('0');
  await counter.click();
  await expect(counter).toHaveText('1');
  await counter.press('Enter');
  await expect(counter).toHaveText('2');
  await page.getByRole('tab', { name: /index\.html/ }).press('Enter');
  await expect(page.getByTestId('responsive-code-editor')).toBeVisible();
  await expect(page).toHaveURL(/[?&]panel=editor(?:&|$)/);
  await page.reload();
  await expect(page.getByTestId('responsive-code-editor')).toBeVisible();
});

for (const choice of [
  'editor URL',
  'saved editor',
  'different revision',
  'missing script',
  'empty document',
  'stopped',
] as const) {
  test(`single HTML keeps the editor for ${choice}`, async ({ page }) => {
    const html =
      choice === 'missing script'
        ? '<h1>Waiting</h1><script src="/missing.js"></script>'
        : choice === 'empty document'
          ? '<title>Empty</title>'
          : standalone;

    const id = await importPreviewProject(page, html, false);

    if (choice === 'saved editor' || choice === 'different revision') {
      await page.route(`**/projects/${id}/ide-state`, async (route) => {
        if (route.request().method() !== 'GET') {
          return route.continue();
        }

        const response = await route.fetch();
        const data = await response.json();

        if (choice === 'saved editor') {
          data.ideState.state.ui = { selectedFile: '/home/project/index.html', activeWorkspacePanel: 'editor' };
        } else {
          data.ideState.version += 1;
        }

        return route.fulfill({
          response,
          json: data,
          headers: { ...response.headers(), etag: '"' + data.ideState.version + '"' },
        });
      });
    }

    if (choice === 'stopped') {
      await page.addInitScript((project) => sessionStorage.setItem('vibecore.preview-stopped:' + project, '1'), id);
    }

    const restored = page.waitForResponse(
      (response) => response.url().endsWith(`/projects/${id}/ide-state`) && response.request().method() === 'GET',
    );
    await page.goto(`/projects/${id}/ide${choice === 'editor URL' ? '?panel=editor' : ''}`);
    await restored;
    await expect(page.getByRole('tab', { selected: true, name: /index\.html/ })).toBeVisible();
    await expect(page.getByTestId('responsive-code-editor')).toBeVisible();
    await expect(page.getByTestId('preview-iframe')).not.toBeVisible();
  });
}
