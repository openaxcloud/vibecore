import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { preprocessCSS, resolveConfig } from 'vite';

let css: string;

test.beforeAll(async () => {
  const file = resolve('app/components/chat/Markdown.module.scss');

  const config = await resolveConfig(
    {
      configFile: false,
      envFile: false,
      css: { preprocessorOptions: { scss: { api: 'modern' } }, modules: { generateScopedName: '[local]' } },
    },
    'build',
  );
  css = (await preprocessCSS(await readFile(file, 'utf8'), file, config)).code;
});

for (const [lang, phrase] of [
  ['fr', 'Vérifiez les éléments à l’écran et les échéances.'],
  ['en', 'Review the items on screen and their deadlines.'],
]) {
  for (const width of [320, 390, 1440]) {
    test(`nested Markdown list wraps direct text at ${width}px (${lang})`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });

      const token = 'ABCDEF1234'.repeat(20);
      const markdown = `- ${phrase}\n  - ${token}\n  - ${Array(5).fill(phrase).join(' ')}`;

      const html = renderToStaticMarkup(
        createElement(ReactMarkdown, { className: 'MarkdownContent', children: markdown }),
      );
      await page.setContent(
        `<!doctype html><html lang="${lang}"><style>${css}</style><main style="max-width:740px;overflow:hidden">${html}</main></html>`,
      );

      const items = page.locator('li li');
      await expect(items).toHaveCount(2);
      await expect(items.first()).toHaveText(token);

      for (const item of await items.all()) {
        const box = await item.evaluate((li) => {
          const range = document.createRange();
          range.selectNodeContents(li);

          return {
            available: li.clientWidth,
            longestLine: Math.max(...Array.from(range.getClientRects(), (rect) => rect.width)),
            indent: li.getBoundingClientRect().left - li.parentElement!.getBoundingClientRect().left,
          };
        });

        expect(box.indent).toBeGreaterThan(0);
        expect(box.longestLine).toBeLessThanOrEqual(box.available + 1);
      }
    });
  }
}

test('wide tables and code inside nested lists keep their own horizontal scroll', async ({ page }) => {
  const token = 'ABCDEF1234'.repeat(20);
  const markdown = `- Parent\n  - Item\n\n    | ID |\n    | --- |\n    | ${token} |\n\n    ~~~js\n    const id = "${token}";\n    ~~~`;

  const html = renderToStaticMarkup(
    createElement(ReactMarkdown, { className: 'MarkdownContent', remarkPlugins: [remarkGfm], children: markdown }),
  );

  await page.setContent(`<!doctype html><style>${css}</style><main style="width:400px">${html}</main>`);

  for (const selector of ['table', 'pre']) {
    const offset = await page.locator(`li li ${selector}`).evaluate((node) => {
      node.scrollLeft = 100;

      return node.scrollLeft;
    });

    expect(offset).toBeGreaterThan(0);
  }
});
