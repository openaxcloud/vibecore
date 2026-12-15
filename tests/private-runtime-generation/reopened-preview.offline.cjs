// Run with node --import tsx. No server: all page traffic is fulfilled or aborted locally.
const assert = require('node:assert/strict');
const { chromium } = require('@playwright/test');
const { checkReopenedPreview } = require('./reopened-preview.ts');
(async () => {
  const browser = await chromium.launch({executablePath: process.env.CHROMIUM_PATH});
  try {
    for (const result of ['B', 'A', 'A+B', 'other-project', 'other-workspace']) {
      const page = await browser.newPage({serviceWorkers:'block'});
      try {
        const editor = new URL('https://recipe.invalid/projects/p/ide');
        const url = result === 'other-project' ? editor.href.replace('/p/', '/q/') : editor.href;
        const content = result === 'A+B' ? '<span>A</span><span>B</span>' : result === 'A' ? 'A' : 'B';
        const html = '<button onclick="document.querySelector(\'output\').innerHTML=document.querySelector(\'template\').innerHTML">Go</button><output>Start</output><template>'+content+'</template>';
        await page.route('**/*', route => route.request().url() === url ? route.fulfill({
          contentType:'text/html', body:'<div class="bolt-project-statusbar-workspace" data-workspace-id="'+(result === 'other-workspace'?'z':'w')+'"></div><iframe></iframe>'
        }) : route.abort());
        await page.goto(url);
        await page.locator('iframe').evaluate((el, src) => {el.srcdoc=src;}, html);
        const check = () => checkReopenedPreview(page,page.frameLocator('iframe'),{editor,workspace:'w',button:'Go',before:'Start',a:'A',b:'B'});
        if(result === 'B') await check();
        else await assert.rejects(check, {'A':/getByText\('B'/,'A+B':/getByText\('A'/,'other-project':/toHaveURL/,'other-workspace':/data-workspace-id/}[result]);
        console.log('PASS', result);
      } finally { await page.close(); }
    }
  } finally { await browser.close(); }
})().catch(error=>{console.error(error); process.exitCode=1;});
