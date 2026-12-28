import { expect } from '@playwright/test';
import { test } from './helpers/ide-failure-receipt';

for (const width of [1440, 768]) {
  for (const language of ['en', 'fr']) {
    test(`first Run preserves keyboard editing through the preview — ${language}, ${width}px`, async ({
      page,
      baseURL,
      recordIdeState,
    }) => {
      test.setTimeout(150_000);
      await page.setViewportSize({ width, height: width === 768 ? 1024 : 900 });

      const api = process.env.SAAS_API_URL ?? 'http://127.0.0.1:3001';

      const registration = await page.request.post(`${api}/auth/register`, {
        data: { email: `orientation-${crypto.randomUUID()}@local.test`, password: 'Synthetic123!', name: 'Run QA' },
      });
      expect(registration.ok()).toBeTruthy();

      const { organization, token } = await registration.json();

      const created = await page.request.post(`${api}/orgs/${organization.id}/projects`, {
        headers: { authorization: `Bearer ${token}` },
        data: { name: 'First Run QA' },
      });
      expect(created.ok()).toBeTruthy();

      const { project } = await created.json();
      await page.context().addCookies([
        { name: 'vc_session', value: token, url: baseURL!, httpOnly: true },
        { name: 'vibecore-lang', value: language, url: baseURL! },
      ]);
      await page.route('**/api/models', (route) => route.fulfill({ json: { modelList: [] } }));
      await page.goto(`/projects/${project.id}/ide?panel=files`, { waitUntil: 'commit' });

      const file = page.getByRole('button', { name: 'README.md', exact: true }).filter({ visible: true }).first();
      await file.press('Enter');

      const editor = page.locator('.cm-content:visible,.monaco-editor .view-lines:visible').first();
      await expect(editor).toBeVisible();

      const input = page
        .locator(
          '.cm-content[contenteditable=true]:visible,.monaco-editor textarea:visible,.monaco-editor [role=textbox]:visible',
        )
        .first();
      await input.press('Control+End');
      await page.keyboard.type(' keyboard-run-marker');
      await expect(editor).toContainText('keyboard-run-marker');

      const contents = await editor.innerText();
      expect(contents.trim()).not.toBe('');

      const run = page.getByTestId(width === 768 ? 'button-play-stop' : 'button-run-stop');

      if (width === 1440) {
        await page.clock.install();
      }

      await recordIdeState('before-run-key', project.id);
      await run.press('Enter');

      if (width === 768) {
        const stopped = page.getByTestId('preview-not-running-state').filter({ visible: true });
        await expect(stopped.getByRole('heading')).toHaveText(
          language === 'fr' ? 'Votre application n’est pas démarrée' : 'Your app is not running',
        );
        await expect(stopped.locator('.bolt-preview-not-running-run')).toHaveText(
          language === 'fr' ? 'Exécuter pour afficher l’application' : 'Run to preview your app',
        );
        await page.screenshot({ path: test.info().outputPath('run-not-started.png') });
        await page.getByTestId('mobile-bottom-navigation').getByTestId('button-add-tab').press('Enter');
        await page.getByTestId('tool-item-group-code').press('Enter');
        await page.getByTestId('tool-item-editor').press('Enter');
      } else {
        const notice = page
          .getByRole('button', { name: language === 'fr' ? 'Afficher les journaux' : 'View logs', exact: true })
          .filter({ visible: true })
          .first();
        await expect(notice).toBeVisible();
        await page.clock.fastForward(185_000);

        const restart = page
          .getByRole('button', {
            name: language === 'fr' ? 'Relancer le démarrage' : 'Restart startup',
            exact: true,
          })
          .filter({ visible: true })
          .first();
        await expect(restart).toBeVisible();

        const opener = page
          .getByRole('button', { name: language === 'fr' ? 'Journaux de la webview' : 'Webview logs', exact: true })
          .filter({ visible: true })
          .first();
        await page.screenshot({ path: test.info().outputPath('run-stalled.png') });
        await opener.press('Enter');

        const close = page.locator('.bolt-preview-logs-close:visible').first();
        await close.press('Enter');
        await expect(close).toBeHidden();
        await expect(opener).toBeFocused();
        await expect(opener).toBeVisible();
        await opener.click();
        await close.click();
        await expect(close).toBeHidden();
        await expect(opener).toBeFocused();
        await opener.click();
        await expect(close).toBeVisible();

        await opener.evaluate((button) => {
          button.addEventListener(
            'focus',
            () => {
              document.body.dataset.previewRefocused = 'true';
            },
            { once: true },
          );
        });
        await file.click();
        await expect(editor).toBeVisible();
        await expect(editor, 'First marker after returning from preview logs').toContainText('keyboard-run-marker');
        await editor.click();
        await page.keyboard.type(' return-marker');
        await expect(editor).toContainText('return-marker');
        expect(await page.locator('body').getAttribute('data-preview-refocused')).toBeNull();

        const beforeUndo = await editor.innerText();
        await page.keyboard.press('Control+z');

        const afterUndo = await editor.innerText();
        await test.info().attach('first-run-visible-text.json', {
          body: JSON.stringify({ beforeUndo, afterUndo }, null, 2),
          contentType: 'application/json',
        });
      }

      await expect.poll(() => editor.innerText()).toBe(contents);
    });
  }
}
