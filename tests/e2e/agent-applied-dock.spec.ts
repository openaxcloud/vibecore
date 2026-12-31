import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { expect, test, type Locator } from '@playwright/test';
import { build } from 'esbuild';
import { compileAsync } from 'sass-embedded';

let script: string;
let css: string;

/*
 * Mount the persistent portal and the real scroll hook without booting the IDE.
 * ScrollToBottom is private to BaseChat, so reproduce only its dock and binding.
 */
test.beforeAll(async () => {
  const local = createRequire(import.meta.url);
  css = [
    readFileSync(local.resolve('react-toastify/dist/ReactToastify.css'), 'utf8'),
    readFileSync(local.resolve('@unocss/reset/tailwind-compat.css'), 'utf8'),
    (await compileAsync('app/styles/index.scss')).css,
  ].join('\n');

  const bundle = await build({
    bundle: true,
    write: false,
    jsx: 'automatic',
    alias: { '~': resolve('app') },
    define: { 'import.meta.env': '{"SSR":false,"DEV":false}' },
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import { createRoot } from 'react-dom/client';
        import i18n from 'i18next';
        import { initReactI18next } from 'react-i18next';
        import { AppliedFilesNoticeDock, AppliedFilesNoticeHost } from '~/components/chat/AppliedFilesNoticeDock';
        import { showCoalescedAppliedToast } from '~/components/chat/AppliedFilesToast';
        import { analyserGeneration } from '~/lib/runtime/generation-incomplete';
        import { StickToBottom } from '~/lib/hooks/StickToBottom';

        i18n.use(initReactI18next).init({ lng: 'fr', resources: { fr: { translation: {} } } }).then(() => {
          createRoot(document.querySelector('main')).render(<>
            <StickToBottom className="bolt-project-agent-scroll" initial="instant" resize="instant"
              style={{display:'flex',flexDirection:'column',height:'100%',position:'relative'}}>
              {({isAtBottom, scrollToBottom}) => <>
                <StickToBottom.Content role="log" className="bolt-project-agent-transcript">
                  {Array.from({length: 100}, (_, i) => <p key={i}>Message {i}</p>)}
                </StickToBottom.Content>
                {!isAtBottom && <div className="bolt-agent-scroll-dock">
                  <button className="bolt-agent-scroll-to-bottom" onClick={() => scrollToBottom()}>Dernier message</button>
                </div>}
                <AppliedFilesNoticeDock />
              </>}
            </StickToBottom>
            <AppliedFilesNoticeHost />
          </>);
          window.addEventListener('apply', ({detail: incomplete}) => {
            const files = {'index.html':'<script type="module" src="/src/main.tsx"></script>', 'src/App.tsx':'export default 1'};
            if (!incomplete) files['src/main.tsx'] = 'import "./App"';
            showCoalescedAppliedToast(Object.keys(files), {
              onUndoAll: () => document.body.dataset.undo = 'called',
            }, analyserGeneration(files, {fermetureDeSecours: false}));
          });
        });
      `,
    },
  });
  script = bundle.outputFiles[0].text;
});

async function checkWidth(dock: Locator) {
  expect(
    await dock.evaluate((node) =>
      [document.documentElement, node, ...node.querySelectorAll('.Toastify__toast-container, .Toastify__toast')].map(
        (el) => el.scrollWidth - el.clientWidth,
      ),
    ),
  ).toEqual([0, 0, 0, 0]);
}

for (const width of [390, 1440]) {
  test(`applied files preserve the reading position and expose incomplete generation at ${width}px`, async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.setViewportSize({ width, height: 844 });
    await page.route('**/*', (route) =>
      route.request().isNavigationRequest()
        ? route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><html lang="fr" data-theme="dark"><meta name="viewport" content="width=device-width,initial-scale=1"><body>
        <div class="bolt-project-statusbar"></div>
        <main class="${width < 600 ? 'bolt-responsive-ide-mobile' : ''}" data-mobile-panel="chat" style="width:min(100%,420px);height:80vh"></main></body></html>`,
          })
        : route.abort(),
    );
    await page.goto('http://localhost/');
    await page.addStyleTag({ content: css });
    await page.addScriptTag({ content: script });

    const dock = page.locator('.bolt-agent-applied-notice-dock');
    const port = page.getByRole('log').locator('..');
    const pill = page.getByRole('button', { name: 'Dernier message' });
    const remaining = () => port.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
    await expect.poll(remaining).toBeLessThanOrEqual(1);
    await port.evaluate((el) => (el.scrollTop = 120));
    await expect(pill).toBeVisible();

    const reading = () => port.evaluate((el) => [el.scrollTop, el.scrollHeight, el.clientWidth]);
    const before = await reading();
    expect(before[0]).toBe(120);

    await page.evaluate(() => window.dispatchEvent(new CustomEvent('apply', { detail: false })));

    const success = dock.locator('.Toastify__toast--success');

    // Only the controls take pointer events. Hover a real target to pause auto-close.
    const summary = success.locator('summary');
    await summary.hover();
    await expect(success).toBeInViewport({ ratio: 1 });
    await expect(success.getByRole('status')).toHaveText('3 fichiers appliqués');

    const height = () => dock.evaluate((el) => el.getBoundingClientRect().height);
    const compact = await height();

    // One 44px touch row plus borders and a small allowance for font metrics.
    expect(compact).toBeGreaterThanOrEqual(44);
    expect(compact).toBeLessThanOrEqual(56);
    await checkWidth(dock);
    expect(await reading()).toEqual(before);
    expect(await pill.evaluate((el) => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(
      await dock.evaluate((el) => el.getBoundingClientRect().top),
    );

    await summary.click();
    await success.getByText('src/main.tsx').click({ trial: true });
    expect(await height()).toBeGreaterThan(compact);
    await checkWidth(dock);
    expect(await reading()).toEqual(before);
    await summary.click();
    await expect(success.getByText('src/main.tsx')).toBeHidden();
    await expect.poll(height).toBe(compact);
    await success.getByRole('button', { name: 'Tout annuler' }).click();
    await expect(page.locator('body')).toHaveAttribute('data-undo', 'called');
    await success.getByRole('button', { name: 'Tout fermer' }).click();
    await expect(dock.locator('.Toastify__toast')).toHaveCount(0);

    await page.evaluate(() => window.dispatchEvent(new CustomEvent('apply', { detail: true })));

    const warning = dock.locator('.Toastify__toast--warning');
    const message = warning.getByRole('status').locator('span');
    await expect(message).toContainText('La génération s’est arrêtée');
    await expect(message).toContainText('index.html réclame src/main.tsx');
    await warning.locator('summary').hover();
    await expect(message).toBeVisible();
    await expect(message).toBeInViewport({ ratio: 1 });

    // The full warning occupies its own row above the actions.
    const close = warning.getByRole('button', { name: 'Tout fermer' });
    expect(await close.evaluate((el) => el.getBoundingClientRect().top)).toBeGreaterThanOrEqual(
      await message.evaluate((el) => el.getBoundingClientRect().bottom),
    );
    expect(await height()).toBeGreaterThan(56);
    await checkWidth(dock);
    expect(await reading()).toEqual(before);
    await pill.click();
    await expect.poll(remaining).toBeLessThanOrEqual(1);
    await expect(pill).toBeHidden();
    await close.click();
    await expect(warning).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}
