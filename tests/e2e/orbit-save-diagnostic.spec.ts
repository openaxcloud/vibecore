import { expect, test } from '@playwright/test';
import { clickOrbitSave } from './helpers/orbit-save';
import RuntimeBrowserProof from '../../scripts/qa/runtime-browser-proof';

for (const covered of [false, true]) {
  test('Orbit save diagnostic with parent overlay ' + covered, async ({ page }) => {
    await page.setContent('<iframe title="preview"></iframe>');
    const frame = page.frameLocator('iframe');
    await page.locator('iframe').evaluate((el) => {
      if (!(el instanceof HTMLIFrameElement)) throw new Error('Expected iframe');
      el.srcdoc =
        "<button onclick=\"document.querySelector('output').textContent='saved'\">Save lead</button><output>pending</output>";
    });
    const button = frame.getByRole('button', { name: 'Save lead' });
    await expect(button).toBeVisible();
    if (covered)
      await page.evaluate(() => {
        const overlay = document.createElement('div');
        overlay.textContent = 'private-marker';
        overlay.style.cssText = 'position:fixed;inset:0;background:white';
        document.body.append(overlay);
      });
    const lines: string[] = [];
    const original = console.log;
    const reporter = new RuntimeBrowserProof();
    try {
      console.log = (line: string) => lines.push(line);
      if (covered) await expect(clickOrbitSave(page, button)).rejects.toThrow(/Timeout/);
      else await clickOrbitSave(page, button);
      const phases = covered ? ['before', 'failed'] : ['before'];
      const expected = phases.map(
        (phase) =>
          `ORBIT_SAVE ${phase} frames=1 buttons=1 visible=true enabled=true inner=target outer=${covered ? 'other' : 'target'}`,
      );
      expect(lines).toEqual(expected);
      lines.length = 0;
      for (const line of expected) reporter.onStdOut(Buffer.from(line + '\n'));
      reporter.onStdOut(expected[0] + ' private-marker');
      expect(lines).toEqual(expected);
    } finally {
      console.log = original;
    }
    await expect(frame.locator('output')).toHaveText(covered ? 'pending' : 'saved');
  });
}
