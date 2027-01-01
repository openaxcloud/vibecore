import { expect, test } from '@playwright/test';
import { build } from 'esbuild';

/*
 * Native button disabling can move focus to <body>. Exercise the browser's
 * keyboard activation and focus order with an isolated, deferred store.
 */
declare global {
  interface Window {
    desktopPreviewTest: {
      show(id: string): void;
      calls: string[];
      update(status: string, stopped?: boolean): void;
      refuse(): void;
    };
  }
}

async function buildPreviewScript(): Promise<string> {
  const result = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import {createRoot} from 'react-dom/client';
        import {DesktopPreviewRunButton} from './app/components/project-ide/DesktopPreviewRunButton';
        const root = createRoot(document.querySelector('main'));
        window.desktopPreviewTest.show = id => root.render(
          <DesktopPreviewRunButton projectId={id} language={document.documentElement.lang} runtimeRunning={false}/>
        );
        window.desktopPreviewTest.show('A');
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
            window.desktopPreviewTest = { calls: [] };
            window.desktopPreviewTest.update = (status, stopped = false) => {
              previewStoppedByUser.set(stopped);
              previewServerState.set({status});
            };
            export const workbenchStore = {
              previewServerState, previewStoppedByUser,
              async startPreviewServer({intent}) {
                window.desktopPreviewTest.calls.push(intent);
                if (window.desktopPreviewTest.calls.length === 1) throw Error('rejected');
                window.desktopPreviewTest.update('running');
              },
              async stopPreviewServer({raison}) {
                window.desktopPreviewTest.calls.push(raison);
                window.desktopPreviewTest.update('stopping', true);
                await new Promise((_, reject) => {
                  window.desktopPreviewTest.refuse = () => {
                    window.desktopPreviewTest.update('error', true);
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

  return result.outputFiles[0].text;
}

test.describe('Desktop preview focus', () => {
  let script: string;

  test.beforeAll(async () => {
    test.setTimeout(180_000);
    script = await buildPreviewScript();
  });

  test.use({ offline: true, serviceWorkers: 'block' });

  for (const lang of ['fr', 'en']) {
    const fr = lang === 'fr';
    const retryRun = fr ? 'Réessayer de lancer le projet' : 'Retry run';
    const retryStop = fr ? 'Réessayer l’arrêt' : 'Retry stop';
    const failedStop = fr ? 'Impossible d’arrêter l’aperçu' : 'Failed to stop preview';

    for (const gesture of ['Escape', 'PageDown', 'wheel']) {
      test(`desktop preview leaves focus alone after ${gesture} (${lang})`, async ({ page }) => {
        await page.setContent(`<html lang="${lang}"><body style="min-height:400vh"><main></main></body></html>`);
        await page.addScriptTag({ content: script });
        await page.evaluate(() => window.desktopPreviewTest.update('running'));

        const button = page.getByTestId('button-run-stop');
        await expect(button).toHaveAttribute('aria-pressed', 'true');
        await page.keyboard.press('Tab');
        await expect(button).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(button).toBeDisabled();

        if (gesture === 'wheel') {
          await page.mouse.wheel(0, 800);
        } else {
          await page.keyboard.press(gesture);
        }

        if (gesture !== 'Escape') {
          await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(100);
        }

        await page.evaluate(() => window.desktopPreviewTest.refuse());
        await expect(button).toHaveAccessibleName(retryStop);
        await expect(button).toHaveAccessibleDescription(failedStop);
        await expect(button).toBeEnabled();
        await page.evaluate(
          () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
        );
        expect(await page.evaluate(() => window.desktopPreviewTest.calls)).toEqual(['utilisateur']);
        expect(await button.evaluate((node) => node === document.activeElement)).toBe(false);
      });
    }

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
          await page.evaluate(() => window.desktopPreviewTest.refuse());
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
          window.desktopPreviewTest.update('idle');
          window.desktopPreviewTest.show('B');
        });
        await expect(button).toHaveAccessibleName(fr ? 'Exécuter' : 'Run');
        await page.evaluate(() => window.desktopPreviewTest.update('stopping', true));
        await expect(button).toBeDisabled();
        await page.evaluate(() => window.desktopPreviewTest.update('error', true));
        await expect(button).toHaveAccessibleName(retryStop);
        await expect(button).not.toBeFocused();
        expect(await page.evaluate(() => window.desktopPreviewTest.calls)).toEqual([
          'user',
          'user',
          'utilisateur',
          'utilisateur',
          'utilisateur',
        ]);
      });
    }
  }
});
