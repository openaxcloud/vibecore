import { expect, test } from '@playwright/test';
import { compileAsync } from 'sass-embedded';

test.describe(() => {
  let css: string;

  test.beforeAll(async () => {
    test.setTimeout(60_000);
    css = (await compileAsync('app/styles/index.scss')).css;
  });

  test.beforeEach(async ({ page }) => {
    await page.route('**/*', (route) => route.abort());
  });

  test('an unbroken detection reason wraps inside the managed publication grid', async ({ page }) => {
    await page.setContent(`
    <style>${css} body { margin: 0; } * { box-sizing: border-box; }</style>
    <div class="bolt-project-deploy-tool" style="width:288px">
      <div style="display:grid">
        <div style="display:grid">
          <p style="display:flex"><span aria-hidden="true">!</span>
            <span class="vc-managed-publish-reason">${'x'.repeat(160)}</span>
          </p>
        </div>
        <form class="vc-managed-publish-form"></form>
      </div>
    </div>`);

    const panel = page.locator('.bolt-project-deploy-tool');
    expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);

    const reason = panel.locator('.vc-managed-publish-reason');
    expect(await reason.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    expect(await reason.evaluate((el) => el.getBoundingClientRect().height)).toBeGreaterThan(40);
  });

  test('Tab exposes the entire environment textarea even when its caret is already visible', async ({ page }) => {
    await page.setViewportSize({ width: 288, height: 844 });
    await page.setContent(`
    <style>${css} body { margin: 0; } * { box-sizing: border-box; }</style>
    <div class="bolt-responsive-ide bolt-responsive-ide-mobile">
      <div class="bolt-workbench-mobile bolt-workbench-mobile-service fixed">
        <div class="bolt-project-service-panel" data-panel="deployments">
          <div class="min-h-0" style="overflow:auto;flex:1">
            <div class="bolt-project-deploy-tool">
              <form class="vc-managed-publish-form" style="display:grid;gap:24px;padding-bottom:240px">
                <input name="domain">
                <textarea name="envVars" style="height:62px"></textarea>
              </form>
            </div>
          </div>
        </div>
      </div>
      <nav class="bolt-mobile-replit-nav"><div class="bolt-mobile-replit-nav-inner"></div></nav>
    </div>`);

    const field = page.locator('textarea');
    const dockTop = await page.locator('nav').evaluate((nav) => nav.getBoundingClientRect().top);
    await field.evaluate((el, top) => {
      el.closest('form')!.style.paddingTop = `${top + 10 - el.getBoundingClientRect().bottom}px`;
    }, dockTop);
    await page.locator('input').focus();
    expect(await field.evaluate((el) => el.getBoundingClientRect().bottom)).toBeCloseTo(dockTop + 10, 0);
    await page.keyboard.press('Tab');
    await expect(field).toBeFocused();
    await expect
      .poll(() =>
        field.evaluate((el, top) => {
          const rect = el.getBoundingClientRect();
          return rect.bottom <= top && document.elementFromPoint(rect.left + rect.width / 2, rect.bottom - 3) === el;
        }, dockTop),
      )
      .toBe(true);
  });

  test('Tab keeps Other providers above the fixed mobile navigation', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.setContent(`
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <style>${css} body { margin: 0; } * { box-sizing: border-box; }</style>
    <div class="bolt-responsive-ide-mobile">
      <div class="bolt-workbench-mobile bolt-workbench-mobile-service fixed" style="position:fixed;height:calc(100dvh - var(--vc-mobile-shell-top))">
        <div class="bolt-project-service-panel" data-panel="deployments">
          <div class="min-h-0" style="overflow:auto;flex:1">
            <div class="bolt-project-deploy-tool">
              <form class="vc-managed-publish-form"><button type="button">Publish</button></form>
              <details><summary>Other providers</summary></details>
            </div>
          </div>
        </div>
      </div>
      <footer style="position:fixed;bottom:0;inset-inline:0;height:var(--vc-mobile-shell-bottom);z-index:1000"></footer>
    </div>`);

    // Position the next tab stop under the dock but inside the scrollport.
    const summary = page.locator('summary');
    await summary.evaluate((el) => {
      const dock = document.querySelector('footer')!.getBoundingClientRect();
      document.querySelector('form')!.style.paddingBottom = `${dock.top + 3 - el.getBoundingClientRect().top}px`;
    });
    await page.getByRole('button', { name: 'Publish' }).focus();
    await page.keyboard.press('Tab');
    await expect(summary).toBeFocused();
    await expect
      .poll(() =>
        summary.evaluate(
          (el) => el.getBoundingClientRect().bottom <= document.querySelector('footer')!.getBoundingClientRect().top,
        ),
      )
      .toBe(true);
  });
});
