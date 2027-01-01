import { expect, test } from '@playwright/test';

const alpha = '/@atelier/alpha?panel=overview';
const beta = '/@atelier/beta?origin=shared&tag=a&tag=b';

for (const locale of ['fr-FR', 'en-US']) {
  for (const mobile of [false, true]) {
    test.describe(`${locale} ${mobile ? 'mobile' : 'desktop'}`, () => {
      test.use({
        locale,
        isMobile: mobile,
        hasTouch: mobile,
        viewport: { width: mobile ? 390 : 1440, height: 844 },
      });

      for (const key of ['collaboration', 'inexistant']) {
        test(`normalizes ${key} without trapping Back or deleting Forward`, async ({ page, context, baseURL }) => {
          const origin = new URL(baseURL!).origin;
          const french = locale === 'fr-FR';
          const alias = key === 'collaboration';
          const normalized = alias ? beta + '&panel=collaborators' : beta;
          const initial = alias ? 'collaborators' : mobile ? 'agent' : 'editor';
          const settings = french ? 'Paramètres' : 'Settings';

          await context.addCookies([{ name: 'vc_session', value: 'synthetic-local-only', url: origin }]);
          await context.route('**/*', (route) => {
            const request = route.request();
            const url = new URL(request.url());

            if (url.origin !== origin || request.method() !== 'GET') {
              return route.abort();
            }

            // Keep background services (including model discovery) out of this navigation test.
            if (/^\/api\/(models|configured-providers|ai)\b|\/collaboration-ws$/.test(url.pathname)) {
              return route.abort();
            }

            return route.continue();
          });

          async function check(path: string, panel: string) {
            await expect(page).toHaveURL(origin + path);
            await expect(page).toHaveTitle(path === alpha ? /Projet alpha/ : /Projet beta/);

            const active = mobile
              ? page.getByTestId('tab-' + panel).and(page.locator('[aria-pressed=true]'))
              : page.locator(`[role=tab][data-panel="${panel}"][aria-selected=true]`);
            await expect(active.first()).toBeVisible();
          }

          await page.goto(alpha);
          await check(alpha, 'overview');

          const start = await page.evaluate(() => history.length);
          await page.goto(beta + '&panel=' + key);

          if (!alias) {
            await expect(
              page.getByText(french ? /Panneau « inexistant » inconnu/ : /Unknown panel “inexistant”/).first(),
            ).toBeVisible();
          }

          await check(normalized, initial);
          expect(await page.evaluate(() => history.length)).toBe(start + 1);
          await page.reload();
          await check(normalized, initial);

          if (mobile) {
            await page.getByTestId('button-add-tab').tap();

            const sheet = page.getByTestId('tools-sheet');
            await sheet
              .getByRole('button', { name: french ? 'Projet / Connexions' : 'Project / Connections', exact: true })
              .tap();
            await sheet.getByText(settings, { exact: true }).first().tap();
          } else {
            await page.getByRole('button', { name: settings, exact: true }).first().click();
          }

          await check(beta + '&panel=settings', 'settings');
          expect(await page.evaluate(() => history.length)).toBe(start + 2);
          await page.goBack();

          if (alias) {
            await check(normalized, initial);
          } else {
            // A URL without panel leaves the current workspace layout up to the IDE.
            await expect(page).toHaveURL(origin + beta);
            await expect(page).toHaveTitle(/Projet beta/);
          }

          await page.goBack();
          await check(alpha, 'overview');
          await page.goForward();
          await check(normalized, initial);
          await page.goForward();
          await check(beta + '&panel=settings', 'settings');
        });
      }
    });
  }
}
