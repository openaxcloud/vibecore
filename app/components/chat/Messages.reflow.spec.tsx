import { existsSync, readFileSync } from 'node:fs';
import { chromium } from '@playwright/test';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { compileAsync } from 'sass-embedded';
import { createGenerator, presetUno } from 'unocss';
import { it, expect, vi } from 'vitest';
import styles from './Markdown.module.scss';
import { Messages } from './Messages.client';
import { createI18nInstance } from '~/lib/i18n/runtime';

vi.mock('./Artifact', () => ({ Artifact: () => null, openArtifactInWorkbench: vi.fn() }));
vi.mock('./MessagePatchReview', () => ({ MessagePatchReview: () => null }));
vi.mock('./ToolInvocations', () => ({ ToolInvocations: () => null }));
vi.mock('~/lib/persistence/useChatHistory', async () => ({ chatId: (await import('nanostores')).atom(undefined) }));
vi.mock('~/lib/stores/workbench', () => ({ workbenchStore: {} }));
vi.mock('./schedule-applied-files-toast', () => ({ scheduleAppliedFilesToast: vi.fn() }));

const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ?? chromium.executablePath();

it.skipIf(!existsSync(executablePath))('keeps ordinary message text inside both rows on rotation', async () => {
  const reset = readFileSync('node_modules/@unocss/reset/tailwind-compat.css', 'utf8');
  const css = (await compileAsync('app/styles/index.scss')).css;

  // Match the CSS module class on the real rendered nodes, preserving global selectors.
  const markdown = (await compileAsync('app/components/chat/Markdown.module.scss')).css
    .replaceAll('.MarkdownContent', '.' + styles.MarkdownContent)
    .replace(/:global\(([^)]+)\)/g, '$1');

  const uno = await createGenerator({ presets: [presetUno()] });
  const browser = await chromium.launch({ executablePath });

  try {
    const page = await browser.newPage();
    await page.route('**/*', (route) => route.abort());

    for (const lang of ['fr', 'en'] as const) {
      const title = lang === 'fr' ? 'Présentation' : 'Overview';
      const word = title.repeat(24);

      const content = [
        '## ' + title + ' ' + word,
        (lang === 'fr' ? 'Vérifier le texte' : 'Check the text') + ' ' + word + ' `' + word + '`',
        '- ' + word,
        '1. ' + word,
        '| ' + title + ' | ID |\n| --- | --- |\n| ' + word + ' | 42 |',
      ].join('\n\n');

      for (const panel of [true, false]) {
        const markup = renderToStaticMarkup(
          <MemoryRouter>
            <I18nextProvider i18n={createI18nInstance(lang)}>
              <main className={panel ? 'bolt-project-agent-panel' : ''}>
                <Messages
                  projectIdeMode={panel}
                  chatMode="build"
                  addToolResult={vi.fn()}
                  isStreaming={false}
                  messages={[
                    { id: 'user', role: 'user', content },
                    { id: 'agent', role: 'assistant', content },
                  ]}
                />
              </main>
            </I18nextProvider>
          </MemoryRouter>,
        );

        const utilities = await uno.generate(markup);
        await page.setContent(
          `<!doctype html><html lang="${lang}" data-theme="dark"><style>${reset}\n${utilities.css}\n${css}\n${markdown}</style><body>${markup}</body></html>`,
        );

        for (const [width, height] of [
          [320, 768],
          [768, 320],
          [320, 768],
          [390, 768],
          [768, 390],
          [390, 768],
          [768, 1440],
          [1440, 768],
          [768, 1440],
        ] as const) {
          await page.setViewportSize({ width, height });
          expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

          const rows = page.locator('.bolt-chat-message-row');
          expect(await rows.count()).toBe(2);

          for (const row of await rows.all()) {
            const result = await row.evaluate((root, token) => {
              const misses: string[] = [];

              for (const selector of ['h2', 'p', 'ul li', 'ol li', 'code', 'td']) {
                const node = root.querySelector(selector);

                if (!node?.textContent?.includes(token)) {
                  misses.push('missing ' + selector);
                  continue;
                }

                const range = document.createRange();
                range.selectNodeContents(node);

                const boxes = [...range.getClientRects()];
                const bubble = node.closest('.bolt-user-message-bubble,.bolt-assistant-message')!;
                const bounds = bubble.getBoundingClientRect();

                if (bubble.scrollWidth > bubble.clientWidth + 1 || bubble.scrollHeight > bubble.clientHeight + 1) {
                  misses.push('bubble overflow');
                }

                if (
                  !boxes.length ||
                  boxes.some(
                    (box) =>
                      !box.height ||
                      box.top < bounds.top - 1 ||
                      box.bottom > bounds.bottom + 1 ||
                      box.left < Math.max(0, bounds.left) - 1 ||
                      box.right > Math.min(innerWidth, bounds.right) + 1,
                  )
                ) {
                  misses.push(selector);
                }
              }

              const table = root.querySelector('table');

              if (!table || table.scrollWidth > table.clientWidth + 1) {
                misses.push('table overflow');
              }

              for (const [selector, label] of [
                ['th:last-child', 'ID'],
                ['td:last-child', '42'],
              ] as const) {
                const cell = table?.querySelector(selector);

                if (!cell || cell.textContent !== label) {
                  misses.push('missing ' + label);
                  continue;
                }

                const range = document.createRange();
                range.selectNodeContents(cell);

                const fragments = range.getClientRects();
                const bounds = cell.getBoundingClientRect();

                if (
                  fragments.length !== 1 ||
                  !fragments[0].height ||
                  fragments[0].left < bounds.left - 1 ||
                  fragments[0].right > bounds.right + 1
                ) {
                  misses.push('split or clipped ' + label);
                }
              }

              return { role: root.getAttribute('data-message-id'), misses };
            }, word);
            expect.soft(result.misses, JSON.stringify({ lang, panel, width, height, role: result.role })).toEqual([]);
          }
        }
      }
    }
  } finally {
    await browser.close();
  }
});
