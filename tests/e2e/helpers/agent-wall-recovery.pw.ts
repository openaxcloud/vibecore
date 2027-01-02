import { test, expect } from '@playwright/test';
import { build } from 'esbuild';
import { prepareWallDraft } from './agent-wall-draft';

let bundle: string;
test.beforeAll(async () => {
  const result = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
 import {createRoot} from 'react-dom/client';
 import {ChatConflictRecovery} from '~/components/chat/ChatConflictRecovery';
 import i18n from 'i18next';
 import {initReactI18next} from 'react-i18next';
 i18n.use(initReactI18next).init({lng:document.documentElement.lang,resources:{}});
 const root=createRoot(document.querySelector('#root'));
 const show=(conversationId)=>root.render(<ChatConflictRecovery projectId="p" viewerId="v" input="" conversationId={conversationId} host={document.querySelector('main')} />);
 show(sessionStorage.getItem('active')||undefined);
 document.querySelector('#send').onclick=async()=>{
 const response=await fetch('/api/projects/p/ai/conversations',{method:'POST'});
 const id=(await response.json()).conversation.id;
 sessionStorage.setItem('active',id);
 show(id);
 };
 `,
    },
    bundle: true,
    tsconfig: 'tsconfig.json',
    write: false,
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    loader: { '.scss': 'empty' },
    plugins: [
      {
        name: 'exclude-markdown',
        setup(builder) {
          builder.onResolve({ filter: /^\.\/Markdown$/ }, () => ({ path: 'unused', namespace: 'empty' }));
          builder.onLoad({ filter: /.*/, namespace: 'empty' }, () => ({ contents: 'export const Markdown=()=>null;' }));
        },
      },
    ],
  });
  bundle = result.outputFiles[0].text;
});

for (const [width, height, language, patch] of [
  [390, 844, 'fr', false],
  [320, 700, 'en', false],
  [390, 844, 'en', false],
  [320, 700, 'fr', false],
  [1280, 860, 'en', false],
  [390, 844, 'fr', true],
  [320, 700, 'en', true],
] as const) {
  test('recovery ' + width + language + ' patches=' + patch, async ({ page }) => {
    const draft = patch ? 'QA draft' : 'Draft QA';
    await page.setViewportSize({ width, height });

    const recovery = await prepareWallDraft(page, 'p', 'v', draft);
    await page.route('**/*', (r) => {
      const path = new URL(r.request().url()).pathname;

      if (path === '/api/projects/p/ai/conversations') {
        return r.fulfill({ status: 201, json: { conversation: { id: 'c' } } });
      }

      if (path === '/') {
        return r.fulfill({
          contentType: 'text/html',
          body:
            '<html lang="' +
            language +
            '"><body><button id="send">Send</button><main></main><div id="root"></div></body></html>',
        });
      }

      return r.abort();
    });
    await page.goto('https://demo.invalid/');
    await page.addScriptTag({ content: bundle });

    const button = page.getByRole('button', {
      name: language === 'fr' ? 'Brouillon local' : 'Local draft',
      exact: true,
    });
    const inspect = async (text: string) => {
      await button.click({ timeout: 3000 });

      const field = page.getByRole('dialog').getByRole('textbox');
      await expect(field).toHaveValue(text);
      await expect(field).toHaveJSProperty('readOnly', true);
      await page.getByRole('button', { name: language === 'fr' ? 'Fermer' : 'Close', exact: true }).click();
    };
    await inspect('Unsent before creating a conversation');
    await page.getByRole('button', { name: 'Send' }).click();
    await page.waitForFunction(() => sessionStorage.getItem('active') === 'c', null, { timeout: 3000 });
    await inspect(draft);
    await page.reload();
    await page.addScriptTag({ content: bundle });
    await inspect(draft);
    await recovery.verify(0);
  });
}
