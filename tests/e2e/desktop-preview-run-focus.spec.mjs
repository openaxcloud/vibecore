import { expect, test } from '@playwright/test';
import { build } from 'esbuild';

/*
 * Native button disabling can move focus to <body>. Exercise the browser's
 * keyboard activation and focus order with an isolated, deferred store.
 */
let script;
test.beforeAll(async () => {
  const result = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import {createRoot} from 'react-dom/client';
        import {DesktopPreviewRunButton} from './app/components/project-ide/DesktopPreviewRunButton';
        const root = createRoot(document.querySelector('main'));
        window.show = id => root.render(
          <DesktopPreviewRunButton projectId={id} language={document.documentElement.lang} runtimeRunning={false}/>
        );
        window.show('A');
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    alias: { '~': process.cwd() + '/app' },
    plugins: [
      {
        name: 'deferred-preview',
        setup(builder) {
          builder.onResolve({ filter: /^~\/lib\/stores\/workbench$/ }, () => ({ path: 'store', namespace: 'fixture' }));
          builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
            resolveDir: process.cwd(),
            contents: `
            import {atom} from 'nanostores';
            const previewServerState = atom({status: 'idle'});
            const previewStoppedByUser = atom(false);
            window.calls = [];
            window.update = (status, stopped = false) => {
              previewStoppedByUser.set(stopped);
              previewServerState.set({status});
            };
            export const workbenchStore = {
              previewServerState, previewStoppedByUser,
              async startPreviewServer({intent}) {
                window.calls.push(intent);
                if (window.calls.length === 1) throw Error('rejected');
                window.update('running');
              },
              async stopPreviewServer({raison}) {
                window.calls.push(raison);
                window.update('stopping', true);
                await new Promise((_, reject) => {
                  window.refuse = () => {
                    window.update('error', true);
                    reject(Error('rejected'));
                  };
                });
              },
            };
          `,
          }));
        },
      },
    ],
  });

  script = result.outputFiles[0].text;
});

test.use({ offline: true, serviceWorkers: 'block' });

for (const lang of ['fr', 'en']) {
  const fr = lang === 'fr';
  const retryRun = fr ? 'Réessayer de lancer le projet' : 'Retry run';
  const retryStop = fr ? 'Réessayer l’arrêt' : 'Retry stop';
  const failedStop = fr ? 'Impossible d’arrêter l’aperçu' : 'Failed to stop preview';

  for (const key of ['Enter', 'Space']) {
    test(`desktop preview keeps the retry on the right control (${lang}, ${key})`, async ({ page }) => {
      await page.setContent(
        `<html lang="${lang}"><body><main></main><button id="publish">Publish</button></body></html>`,
      );
      await page.addScriptTag({ content: script });

      const button = page.getByTestId('button-run-stop');
      const publish = page.locator('#publish');
      const press = () => page.keyboard.press(key);

      const refuse = async () => {
        await expect(button).toBeDisabled();
        await expect(button).toHaveAttribute('aria-busy', 'true');
        await page.evaluate(() => window.refuse());
        await expect(button).toHaveAccessibleName(retryStop);
        await expect(button).toHaveText(retryStop);
        await expect(button).toHaveAccessibleDescription(failedStop);
        await expect(page.getByRole('status')).toHaveText(failedStop);
      };

      await expect(button).toBeVisible();
      await page.keyboard.press('Tab');
      await expect(button).toBeFocused();
      await press();
      await expect(button).toHaveText(fr ? 'Réessayer' : 'Retry');
      await expect(button).toHaveAccessibleName(retryRun);
      await press();
      await expect(button).toHaveAttribute('aria-pressed', 'true');
      await press();
      await refuse();
      await expect(button).toBeFocused();
      await expect(button).toBeEnabled();

      // Retrying immediately must issue Stop, without another Tab or Run.
      await press();
      await expect(button).toBeDisabled();
      await page.keyboard.press('Tab');
      await expect(publish).toBeFocused();
      await refuse();
      await expect(publish).toBeFocused();

      // A control chosen during Stop can itself disappear or lose focus.
      await page.keyboard.press('Shift+Tab');
      await expect(button).toBeFocused();
      await press();
      await expect(button).toBeDisabled();
      await publish.focus();
      await publish.blur();
      await refuse();
      await expect(button).not.toBeFocused();

      await page.evaluate(() => {
        window.update('idle');
        window.show('B');
      });
      await expect(button).toHaveAccessibleName(fr ? 'Exécuter' : 'Run');
      await page.evaluate(() => window.update('stopping', true));
      await expect(button).toBeDisabled();
      await page.evaluate(() => window.update('error', true));
      await expect(button).toHaveAccessibleName(retryStop);
      await expect(button).not.toBeFocused();
      expect(await page.evaluate(() => window.calls)).toEqual([
        'user',
        'user',
        'utilisateur',
        'utilisateur',
        'utilisateur',
      ]);
    });
  }
}
