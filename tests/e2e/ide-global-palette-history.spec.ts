import { expect, test, type Locator } from '@playwright/test';

for (const language of ['fr', 'en']) {
  for (const reopen of ['keyboard', 'pointer']) {
    test(`Back preserves the reopened palette and its selection (${language}, ${reopen})`, async ({
      page,
      baseURL,
      request,
      isMobile,
    }) => {
      test.setTimeout(90_000);

      const api = process.env.SAAS_API_URL ?? 'http://127.0.0.1:3001';
      const app = baseURL ?? 'http://localhost:5173';

      for (const origin of [app, api]) {
        expect(['localhost', '127.0.0.1']).toContain(new URL(origin).hostname);
      }

      const suffix = crypto.randomUUID();

      const registration = await request.post(`${api}/auth/register`, {
        data: {
          email: `palette-${suffix}@local.test`,
          password: 'Password123!',
          name: 'Palette history',
          organizationName: `Palette ${suffix}`,
        },
      });
      expect(registration.ok()).toBeTruthy();

      const { token, organization } = await registration.json();

      const created = await request.post(`${api}/orgs/${organization.id}/projects`, {
        headers: { authorization: `Bearer ${token}` },
        data: { name: 'Palette history' },
      });
      expect(created.ok()).toBeTruthy();

      const { project } = await created.json();
      await page
        .context()
        .route('**/*', (route) =>
          new URL(route.request().url()).origin === new URL(app).origin ? route.continue() : route.abort(),
        );
      await page.context().routeWebSocket('**/*', (socket) => socket.close());
      await page.context().addCookies([
        { name: 'vc_session', value: token, url: app, httpOnly: true },
        { name: 'vibecore-lang', value: language, url: app },
      ]);

      // The chat has replaced the loading shell by the time it requests its conversations.
      const chatReady = page.waitForResponse('**/ai/conversations*');
      await page.goto(`/projects/${project.id}/ide?panel=preview&lang=${language}`, { waitUntil: 'domcontentloaded' });

      await chatReady;

      const compact = (page.viewportSize()?.width ?? 1440) < 1200;
      const trigger = page.getByTestId(compact ? 'mobile-header-title-search' : 'ide-dock-all-tools');
      const palette = page.getByTestId('project-command-palette');
      const search = page.getByTestId('project-command-palette-search');
      const selected = palette.locator('[role="option"][aria-selected="true"]');
      const point = (target: Locator) => (isMobile ? target.tap() : target.click());

      const database = language === 'fr' ? 'Base de données' : 'Database';

      const panel = (name: string) => {
        if (!compact) {
          return page.locator(`[role="tab"][aria-selected="true"][data-panel="${name}"]`);
        }

        return name === 'preview'
          ? page.locator('[data-mobile-panel="preview"]')
          : trigger.getByText(name === 'database' ? database : 'Git', { exact: true });
      };

      await point(trigger);
      await point(search);
      await search.fill(database);
      await expect(selected.locator('strong')).toHaveText(database);
      await point(selected);
      await expect(search).toBeHidden();
      await expect(page).toHaveURL(/panel=database/);
      await expect(panel('database')).toBeVisible();

      if (reopen === 'keyboard') {
        await page.keyboard.press('Control+t');
      } else {
        await point(trigger);
      }

      await expect(search).toHaveValue('');

      if (isMobile) {
        // Touch-only devices deliberately avoid summoning the software keyboard.
        await point(search);
      } else {
        await expect(search).toBeFocused();
      }

      await page.keyboard.type('Git');

      const verifySelection = async () => {
        await expect(palette).toHaveAttribute('data-mode', compact && reopen === 'pointer' ? 'all' : 'tools');
        await expect(search).toHaveValue('Git');
        await expect(search).toBeFocused();
        await expect(selected.locator('strong')).toHaveText('Git');
        await expect(search).toHaveAttribute('aria-activedescendant', (await selected.getAttribute('id'))!);
      };

      await verifySelection();
      await page.goBack({ waitUntil: 'domcontentloaded' });
      await expect(page).toHaveURL(/panel=preview/);
      await expect(panel('preview')).toBeVisible();
      await verifySelection();

      if (reopen === 'keyboard') {
        await page.keyboard.press('Enter');
      } else {
        await point(selected);
      }

      await expect(search).toBeHidden();
      await expect(page).toHaveURL(/panel=git/);
      await expect(panel('git')).toBeVisible();
    });
  }
}
