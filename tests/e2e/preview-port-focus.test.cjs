const assert = require('node:assert/strict');
const { test } = require('node:test');
const { chromium } = require('@playwright/test');
const { build } = require('esbuild');

// Run from the repository root with node --test tests/e2e/preview-port-focus.test.cjs.
test('choosing a preview port returns keyboard focus to the port selector', async (t) => {
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import React, { useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import { PortDropdown } from './app/components/workbench/PortDropdown';
        function Fixture() {
          const [open, setOpen] = useState(false);
          const [index, setIndex] = useState(0);
          return <PortDropdown isDropdownOpen={open} setIsDropdownOpen={setOpen}
            activePreviewIndex={index} setActivePreviewIndex={setIndex}
            setHasSelectedPreview={() => {}}
            previews={[{port: 3000, ready: true}, {port: 5173, ready: true}]} />;
        }
        createRoot(document.getElementById('root')).render(<Fixture />);
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    define: { 'process.env.NODE_ENV': '"test"' },
  });

  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());

  for (const width of [390, 768]) {
    await t.test(String(width), async (viewportTest) => {
      const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: true });

      try {
        await page.setContent('<div id="root"></div>');
        await page.addScriptTag({ content: bundle.outputFiles[0].text });

        const trigger = page.locator('button[aria-haspopup="dialog"]');

        for (const action of ['keyboard', 'touch', 'escape']) {
          await viewportTest.test(`${width}px ${action}`, async () => {
            await trigger.tap();

            const targetPort = action === 'touch' ? '3000' : '5173';
            const port = page.getByRole('dialog').getByRole('button').filter({ hasText: targetPort });

            if (action === 'touch') {
              await port.tap();
            } else {
              await port.focus();
              await page.keyboard.press(action === 'keyboard' ? 'Enter' : 'Escape');
            }

            assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
            assert.equal((await trigger.textContent()).trim(), action === 'escape' ? '3000' : targetPort);
            assert.ok(await trigger.evaluate((el) => el === document.activeElement), 'focus returns to selector');
          });
        }
      } finally {
        await page.close();
      }
    });
  }
});
