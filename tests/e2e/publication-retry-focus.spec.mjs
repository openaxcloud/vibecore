import assert from 'node:assert/strict';
import { test, expect } from '@playwright/test';
import { build } from 'esbuild';

let script;
test.beforeAll(async () => {
  const js = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import {flushSync} from 'react-dom';
  import {createInstance} from 'i18next';
  import {I18nextProvider} from 'react-i18next';
  import {PublicationReplit} from './app/components/deploy/PublicationReplit';
  const lang=document.documentElement.lang,i18n=createInstance();
  await i18n.init({lng:lang,resources:{}});
  const root=createRoot(document.querySelector('main'));
  window.count=0; window.cancellations=[];
  window.phase=status=>flushSync(()=>root.render(<I18nextProvider i18n={i18n}><PublicationReplit language={lang} ilYA={()=>''} deployments={[{id:'b',status},{id:'a',status:'READY',url:'https://a.invalid'}]} onAnnuler={id=>window.cancellations.push(id)} onRepublier={()=>{window.count++;window.phase('BUILDING')}}/></I18nextProvider>));
  window.phase('BUILDING');
`,
    },
    loader: { '.scss': 'local-css' },
    outfile: 'panel.js',
    format: 'esm',
    jsx: 'automatic',
    bundle: true,
    write: false,
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  script = js.outputFiles[0].text;
});
test.use({
  viewport: { width: 320, height: 640 },
  offline: true,
  serviceWorkers: 'block',
});

for (const lang of ['fr', 'en']) {
  test('Publication: keyboard cancellation and retry (' + lang + ')', async ({ page }) => {
    const requests = [];
    await page.route('**/*', (r) => {
      requests.push(r.request().url());
      return r.abort();
    });
    await page.setContent(
      '<html data-theme="dark" lang="' +
        lang +
        "\"><head><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; connect-src 'none'\"></head><body><button id=\"other\">Menu</button><main ></main></body></html>",
    );
    await page.addScriptTag({ type: 'module', content: script });

    const cancel = page.getByRole('button', { name: lang === 'fr' ? 'Annuler' : 'Cancel', exact: true });
    await cancel.waitFor({ timeout: 5000 });

    for (let i = 0; i < 50 && !(await cancel.evaluate((b) => b === document.activeElement)); i++) {
      await page.keyboard.press('Tab');
    }
    assert.ok(await cancel.evaluate((b) => b === document.activeElement));
    await page.keyboard.press('Enter');
    assert.deepEqual(await page.evaluate(() => window.cancellations), ['b']);
    assert.equal(await page.getByRole('alert').count(), 0);
    await page.evaluate(() => window.phase('FAILED'));
    assert.equal(await page.getByRole('alert').count(), 1);

    const retry = page.getByTestId('publication-republier');
    assert.ok(
      (await page.getByRole('alert').innerText()).includes(lang === 'fr' ? '1 publication a échoué' : '1 build failed'),
    );
    await expect(retry).toBeFocused();
    assert.equal(await page.evaluate(() => window.count), 0);
    await page.keyboard.press('Enter');
    await cancel.waitFor();
    assert.equal(await page.evaluate(() => window.count), 1);

    const other = page.locator('#other');
    await expect(cancel).toBeEnabled();
    await cancel.focus();
    await page.keyboard.press('Enter');
    assert.deepEqual(await page.evaluate(() => window.cancellations), ['b', 'b']);

    for (let i = 0; i < 50 && !(await other.evaluate((b) => b === document.activeElement)); i++) {
      await page.keyboard.press('Tab');
    }
    assert.ok(await other.evaluate((b) => b === document.activeElement));
    await page.evaluate(() => window.phase('FAILED'));
    assert.ok(await other.evaluate((b) => b === document.activeElement));
    assert.equal(await page.evaluate(() => window.count), 1);
    assert.deepEqual(requests, []);
  });
}
