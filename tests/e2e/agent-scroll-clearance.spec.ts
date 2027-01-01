import { expect, test } from '@playwright/test';
import { compileAsync } from 'sass-embedded';

test('agent scroll button clears every line without moving the reading viewport', async ({ page }) => {
  await page.route('**/*', (route) => route.abort());

  const { css } = await compileAsync('app/styles/index.scss');

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.setContent(`<style>${css}</style>
    <main class="bolt-project-agent-scroll" style="display:flex;flex-direction:column;height:460px">
      <div id="port" style="overflow:auto">
        <div class="bolt-project-agent-transcript" data-scrollable-thread>
          <p>${'A long response with a <a href="#more">link to the docs</a>. '.repeat(50)}</p>
          <pre style="overflow:auto">${'const result = read(input);'.repeat(12)}</pre>
        </div>
      </div>
      <div class="bolt-agent-scroll-dock">
        <button class="bolt-agent-scroll-to-bottom" data-vc-tooltip="Latest">↓</button>
      </div>
      <textarea style="flex:none;height:80px"></textarea>
    </main>`);

  const button = page.getByRole('button');
  const port = page.locator('#port');
  const composer = page.locator('textarea');

  for (const width of [288, 368, 680]) {
    await page.locator('main').evaluate((node, value) => {
      node.style.width = value + 'px';
    }, width);

    const bounds = await port.boundingBox();
    const target = await button.boundingBox();

    expect(await port.evaluate((node) => node.scrollHeight > node.clientHeight)).toBe(true);
    expect(target!.y).toBeGreaterThanOrEqual(bounds!.y + bounds!.height + 2);
    expect(target!.y + target!.height).toBeLessThanOrEqual((await composer.boundingBox())!.y);
    await composer.focus();
    await page.keyboard.press('Shift+Tab');
    await expect(button).toBeFocused();
    await button.click({ trial: true });
    await page
      .locator('.bolt-agent-scroll-dock')
      .evaluate((dock) => {
        const parent = dock.parentElement!;
        dock.remove();

        const rect = parent.firstElementChild!.getBoundingClientRect();
        parent.insertBefore(dock, parent.lastElementChild);

        return [rect.width, rect.height];
      })
      .then((size) => expect(size).toEqual([bounds!.width, bounds!.height]));
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => {
    document.body.classList.add('bolt-responsive-ide-mobile');
    document.body.dataset.mobilePanel = 'chat';
    document.querySelector('main')!.style.width = '390px';
  });

  for (const keyboard of ['ferme', 'ouvert']) {
    await page.evaluate((state) => {
      document.documentElement.dataset.vcClavier = state;
    }, keyboard);

    const bounds = await port.boundingBox();
    const target = await button.boundingBox();

    expect(target!.y).toBeGreaterThanOrEqual(bounds!.y + bounds!.height + 2);
    expect(target!.y + target!.height).toBeLessThanOrEqual((await composer.boundingBox())!.y);
    expect(target!.x + target!.width / 2).toBeCloseTo(bounds!.x + bounds!.width / 2, 0);
  }

  await page.locator('.bolt-project-agent-transcript').evaluate((thread) => {
    thread.removeAttribute('data-scrollable-thread');
    thread.textContent = 'Short reply';
  });
  await expect(port).toHaveCSS('margin-bottom', '0px');
});
