import { expect, test } from '@playwright/test';
import { compileAsync } from 'sass-embedded';

test('agent scroll button clears every line and releases its space without shifting text', async ({ page }) => {
  await page.route('**/*', (route) => route.abort());

  const { css } = await compileAsync('app/styles/index.scss');

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.setContent(`<meta name="viewport" content="width=device-width, initial-scale=1">
    <style>${css}</style>
    <body style="margin:0">
    <main class="bolt-project-agent-scroll" style="display:flex;flex-direction:column;height:460px">
      <div id="port" style="overflow:auto">
        <div class="bolt-project-agent-transcript">
          <p>${'A long response with a <a href="#more">link to the docs</a>. '.repeat(100)}</p>
          <pre style="overflow:auto">${'const result = read(input);'.repeat(12)}</pre>
        </div>
      </div>
      <div class="bolt-agent-scroll-dock">
        <button class="bolt-agent-scroll-to-bottom" data-vc-tooltip="Latest">↓</button>
      </div>
      <textarea style="flex:none;height:80px"></textarea>
    </main></body>`);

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

        return [rect.x, rect.y, rect.width, rect.height];
      })
      .then((size) => {
        // Mobile scaling can round Playwright's boundingBox differently from the DOMRect.
        expect(size).toEqual([
          expect.closeTo(bounds!.x, 3),
          expect.closeTo(bounds!.y, 3),
          expect.closeTo(bounds!.width, 3),
          expect.closeTo(bounds!.height + 52, 3),
        ]);
      });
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

  await composer.evaluate((field) => {
    field.setAttribute('class', 'bolt-project-agent-composer bolt-project-agent-composer-has-messages');
  });

  for (const [width, height, inset] of [
    [568, 320, 0],
    [667, 311, 0],
    [844, 315, 21],
    [667, 180, 0],
  ]) {
    await page.setViewportSize({ width, height });
    await page.locator('main').evaluate((main, bottom) => {
      document.documentElement.dataset.vcClavier = innerHeight === 180 ? 'ouvert' : 'ferme';
      main.style.removeProperty('display');
      main.style.width = '100%';
      main.style.height = innerHeight - 48 - bottom + 'px';
    }, inset);

    expect(await page.evaluate(() => [innerWidth, innerHeight])).toEqual([width, height]);

    const bounds = (await port.boundingBox())!;
    const target = (await button.boundingBox())!;

    expect(bounds.height).toBeGreaterThanOrEqual(44);
    expect(target.y).toBeGreaterThanOrEqual(bounds.y + bounds.height + 2);
    expect(target.x + target.width).toBeLessThanOrEqual((await composer.boundingBox())!.x);

    await page
      .locator('.bolt-agent-scroll-dock')
      .evaluate((dock) => {
        const parent = dock.parentElement!;
        const port = dock.previousElementSibling!;
        dock.remove();
        port.scrollTop = port.scrollHeight;

        const last = port.querySelector('pre')!.getBoundingClientRect();
        const rect = port.getBoundingClientRect();
        const margin = getComputedStyle(port).marginBlockEnd;
        parent.insertBefore(dock, parent.lastElementChild);

        return { margin, visible: last.top >= rect.top && last.bottom <= rect.bottom + 1 };
      })
      .then((state) => expect(state).toEqual({ margin: '0px', visible: true }));
  }

  await page.locator('.bolt-agent-scroll-dock').evaluate((dock) => dock.remove());
  await expect(port).toHaveCSS('margin-bottom', '0px');
});
