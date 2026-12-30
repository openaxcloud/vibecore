import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

// Private to the disposable services/api/scripts/skills-proof-server.ts fixture.
test.skip(process.env.SKILLS_LOCAL_PROOF !== '1', 'Requires the disposable local Skills database');

const url = 'http://127.0.0.1:22001';

for (const language of ['fr', 'en']) {
  for (const width of [390, 820, 1280]) {
    test(`Skills • ${language} • ${width}`, async ({ browser }) => {
      test.setTimeout(90000);

      const { token, projectId } = JSON.parse(readFileSync('/tmp/skills-browser-fixture.json', 'utf8'));

      const page = await browser.newPage({
        locale: language,
        viewport: { width, height: 844 },
        hasTouch: width < 900,
        serviceWorkers: 'block',
      });

      try {
        await page.context().addCookies([
          { name: 'vc_session', value: token, url },
          { name: 'vibecore-lang', value: language, url },
        ]);
        await page.addInitScript(() =>
          localStorage.setItem('ecode:user-area-tour:v1', JSON.stringify({ version: 1, status: 'dismissed', step: 0 })),
        );
        await page.route('**/*', (route) => {
          const target = new URL(route.request().url());
          return target.origin === url && !/\/api\/chat|\/runtime\//.test(target.pathname)
            ? route.continue()
            : route.abort();
        });
        await page.goto(`${url}/projects/${projectId}/ide?panel=skills`);

        const panel = page.locator('.bolt-project-skills-panel:visible').first();

        const checkWidth = async () => {
          expect(await panel.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
        };
        await expect(panel).toBeVisible({ timeout: 25000 });

        const french = language === 'fr';
        await checkWidth();

        const journal = panel.getByRole('button', { name: /audit/i });

        if (await journal.count()) {
          await journal.click();
          await expect(panel.locator('ul li').first()).toBeVisible();
          await expect(panel.locator('ul')).not.toContainText('install-approved');

          if (french) {
            await expect(panel.locator('ul')).not.toContainText('(approved)');
          }

          await checkWidth();
          await journal.click();
        }

        await panel.getByRole('button', { name: french ? /Communauté/ : /Community/ }).click();

        const search = panel.getByRole('searchbox', { name: french ? /Rechercher/ : /Search/ });
        await expect(search).toHaveAttribute(
          'placeholder',
          french ? 'Nom, dépôt ou catégorie' : 'Name, repo or category',
        );

        const cards = panel.locator('button[aria-expanded]');
        const total = await cards.count();
        expect(total).toBeGreaterThan(1);

        const category = french ? 'Productivité' : 'Productivity';
        await search.fill('  ' + category.toUpperCase() + '  ');
        await expect(cards.first()).toContainText(category);
        expect(await cards.count()).toBeLessThan(total);
        await search.fill('productivity');
        await expect(cards.first()).toContainText(category);
        await search.fill('no-such-skill-qa');
        await expect(cards).toHaveCount(0);
        await search.clear();
        await expect(cards).toHaveCount(total);
        await cards.first().click();
        await expect(panel.locator('a')).toHaveAttribute('href', /^https:\/\/github\.com\//);
        await checkWidth();
        await cards.first().click();
        await expect(panel.locator('a')).toHaveCount(0);
      } finally {
        await page.close();
      }
    });
  }
}
