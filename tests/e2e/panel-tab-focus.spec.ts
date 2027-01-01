import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { compileAsync } from 'sass-embedded';

let css: string;

test.beforeAll(async () => {
  const reset = readFileSync('node_modules/@unocss/reset/tailwind-compat.css', 'utf8');
  css = reset + (await compileAsync('app/styles/index.scss')).css;
});

for (const theme of ['light', 'dark']) {
  test(`PanelToolTabs keeps keyboard focus inside the scrolling strip (${theme})`, async ({ page }) => {
    await page.route('**/*', (route) => route.abort());

    const layout = (page.viewportSize()?.width ?? 0) < 768 ? 'mobile' : 'desktop';

    await page.setContent(`
      <html data-theme="${theme}">
        <body class="bolt-project-ide-shell bolt-responsive-ide-${layout}">
          <div class="bolt-workbench-mobile-service">
            <div class="bolt-project-tool-tabs">
              <button aria-current="page">Objects</button><button>Settings</button>
            </div>
          </div>
        </body>
      </html>`);
    await page.addStyleTag({ content: css });

    for (const button of await page.getByRole('button').all()) {
      await page.keyboard.press('Tab');
      await expect(button).toBeFocused();

      const edges = await button.evaluate((element) => {
        const strip = element.parentElement!;
        const bounds = strip.getBoundingClientRect();
        const tab = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        const extent = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
        const top = bounds.top + strip.clientTop;
        const left = bounds.left + strip.clientLeft;

        return [
          tab.top - extent - top,
          top + strip.clientHeight - tab.bottom - extent,
          tab.left - extent - left,
          left + strip.clientWidth - tab.right - extent,
        ];
      });

      await expect(button).toHaveCSS('outline-style', 'solid');
      expect.soft(Math.min(...edges), 'focus outline clearance in CSS pixels').toBeGreaterThanOrEqual(0);
    }
  });
}
