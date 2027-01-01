import { expect, test } from '@playwright/test';
import { compileAsync } from 'sass-embedded';

test('desktop agent keeps the same reading width when streaming first overflows', async ({ page }) => {
  await page.route('**/*', (route) => route.abort());

  const { css } = await compileAsync('app/styles/index.scss');

  await page.setContent(`<style>${css}</style>
    <main>
      <div class="bolt-project-agent-scroll">
        <div style="width: 320px; max-height: 200px; overflow: auto">
          <div class="bolt-project-agent-transcript"><p>First message</p></div>
        </div>
      </div>
    </main>`);

  const port = page.locator('.bolt-project-agent-scroll > div');

  for (const scrollbar of ['thin', 'none']) {
    const result = await port.evaluate((element, width) => {
      element.style.setProperty('scrollbar-width', width);

      const thread = element.querySelector<HTMLElement>('.bolt-project-agent-transcript')!;

      const measure = () => ({
        width: thread.getBoundingClientRect().width,
        overflow: element.scrollHeight > element.clientHeight,
      });

      const before = measure();
      const reply = document.createElement('p');
      reply.textContent = 'A new line in a long answer. '.repeat(100);
      thread.append(reply);

      const after = measure();
      reply.remove();

      return { before, after, restored: measure(), gutter: getComputedStyle(element).scrollbarGutter };
    }, scrollbar);

    expect(result.before.overflow).toBe(false);
    expect(result.after.overflow).toBe(true);
    expect(result.after.width).toBeGreaterThan(0);
    expect(result.after.width).toBe(result.before.width);
    expect(result.restored).toEqual(result.before);
    expect(result.gutter).toBe('stable');

    if (scrollbar === 'none') {
      expect(result.before.width).toBe(320);
    }
  }

  await page.locator('main').evaluate((node) => node.classList.add('bolt-responsive-ide-mobile'));
  await expect(port).toHaveCSS('scrollbar-gutter', 'auto');
});
