import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { expect, test as base } from '@playwright/test';

/*
 * The required Chromium suite already builds the app. Serve that build in a
 * separate process so the synthetic API and fetch guard never affect other specs.
 */
const test = base.extend<Record<never, never>, { origin: string }>({
  origin: [
    async ({}, use, worker) => {
      const harness = resolve('docs/bugs/ui-agent-evidence-2026-10-27/harness');
      const port = 18199 + worker.parallelIndex;
      const apiPort = 8199 + worker.parallelIndex;
      const api = `http://127.0.0.1:${apiPort}`;

      const child = spawn(
        process.execPath,
        [
          '--require',
          resolve(harness, 'network-guard.cjs'),
          '--require',
          resolve(harness, 'fixture.cjs'),
          'node_modules/@react-router/serve/bin.js',
          'build/server/index.js',
        ],
        {
          env: {
            NODE_ENV: 'production',
            HOST: '127.0.0.1',
            PORT: String(port),
            FIXTURE_PORT: String(apiPort),
            SYNTHETIC_API_ORIGIN: api,
            API_BASE_URL: api,
            SAAS_API_URL: api,
          },
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      );

      // Keep startup diagnostics without flooding the report with intentional fixture 404s.
      let diagnostics = '';

      child.stderr.setEncoding('utf8').on('data', (chunk) => {
        diagnostics = (diagnostics + chunk).slice(-4096);
      });

      // Reap a stalled child before Playwright abandons fixture setup at 60 s.
      let startupTimer: NodeJS.Timeout | undefined;

      try {
        // Wait for our own server. Never reuse an unrelated listener on this port.
        await new Promise<void>((ready, reject) => {
          startupTimer = setTimeout(() => {
            reject(new Error(`Synthetic IDE startup timed out after 40 s\n${diagnostics}`));
          }, 40_000);
          child.once('error', reject);
          child.once('exit', (code) =>
            reject(new Error(`Synthetic IDE exited before startup (${code})\n${diagnostics}`)),
          );
          createInterface({ input: child.stdout }).on('line', (line) => {
            if (line.startsWith('[react-router-serve] ')) {
              ready();
            }
          });
        }).finally(() => clearTimeout(startupTimer));
        await use(`http://127.0.0.1:${port}`);
      } finally {
        // Both listeners live in this child. React Router's SIGTERM only closes one.
        if (child.pid && child.exitCode === null && child.signalCode === null) {
          const exited = once(child, 'exit', { signal: AbortSignal.timeout(5_000) });
          child.kill('SIGKILL');
          await exited;
        }
      }
    },
    { scope: 'worker', timeout: 60_000 },
  ],
});

test.use({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });

for (const lang of ['fr', 'en']) {
  test(`IDE shortcuts / ${lang}`, async ({ page, context, origin }) => {
    test.setTimeout(180_000);
    await context.route('**/*', (route) => {
      const request = route.request();
      return request.url().startsWith(origin + '/') && request.method() === 'GET'
        ? route.continue()
        : route.fulfill({ status: 503, json: {} });
    });
    await context.routeWebSocket('**/*', (socket) => socket.close());
    await context.addCookies([
      { name: 'vc_session', value: 'synthetic-ui', url: origin },
      { name: 'vibecore-lang', value: lang, url: origin },
    ]);
    await page.addInitScript(() => {
      if (window === window.top) {
        localStorage.setItem('ecode:user-area-tour:v1', JSON.stringify({ version: 1, status: 'dismissed', step: 0 }));
      }
    });
    await page.goto(origin + '/projects/synthetic-first/ide?panel=editor', { waitUntil: 'domcontentloaded' });

    const agent = page.locator('.bolt-project-agent-composer textarea:visible').first();
    await expect(agent).toBeVisible({ timeout: 60000 });

    const press = (key: string) => page.keyboard.press(key);
    const palette = page.getByTestId('project-command-palette-search');

    const hide = page.getByRole('button', {
      name: lang === 'fr' ? 'Masquer le panneau des agents IA' : 'Hide AI agent panel',
      exact: true,
    });
    await hide.hover();
    await expect.soft(page.getByRole('tooltip')).toHaveText((await hide.getAttribute('aria-label')) ?? '');
    await hide.click();
    await expect(agent).toHaveCount(0);
    await press('Control+l');
    await expect(agent).toBeFocused();
    await page.keyboard.type('abc');
    await press('Shift+Enter');
    await press('Shift+?');
    await expect(agent).toHaveValue('abc\n?');
    await press('Control+k');
    await expect(palette).toBeFocused();
    await page.keyboard.type('query');
    await press('Control+Shift+g');
    await expect(palette).toHaveValue('query');
    await expect(palette).toBeFocused();
    await press('Control+l');
    await expect.soft(palette).toBeHidden();
    await expect(agent).toBeFocused();
    await expect(agent).toHaveValue('abc\n?');
    await page.keyboard.type('x');
    await expect(agent).toHaveValue('abc\n?x');
    await press('Escape');
    await press('Control+p');
    await expect(palette).toBeFocused();
    await press('Escape');
    await expect(agent).toBeFocused();
    await page.getByTestId('ide-dock-git').focus();
    await press('Control+Shift+g');
    await expect.soft(page).toHaveURL(/panel=git/);
    await page.getByTestId('ide-dock-git').click();
    await expect(page).toHaveURL(/panel=git/);
    await press('Control+,');
    await expect(page).toHaveURL(/panel=settings/);

    const tabs = page.locator('[role="tab"][data-panel]');

    for (const panel of ['packages', 'database', 'secrets', 'deployments', 'monitoring']) {
      await page.getByTestId('ide-dock-' + panel).click();
      await expect(page).toHaveURL(new RegExp('panel=' + panel));
    }
    await expect(tabs).toHaveCount(9);
    await agent.focus();
    await press('Control+1');
    await expect(agent).toBeFocused();
    await expect(page).toHaveURL(/panel=monitoring/);

    for (let index = 1; index <= 9; index++) {
      await tabs.first().focus();
      await press('Control+' + index);
      await expect.soft(tabs.nth(index - 1)).toHaveAttribute('aria-selected', 'true');
    }
    await expect(agent).toHaveValue('abc\n?x');

    const allTools = page.getByTestId('ide-dock-all-tools');
    await expect.soft(allTools).not.toHaveText(/Ctrl\+T/);
    await allTools.focus();
    await press('Enter');
    await expect(palette).toBeFocused();
    await press('Control+l');
    await expect(palette).toBeHidden();
    await expect(agent).toBeFocused();
    await expect(agent).toHaveValue('abc\n?x');
  });
}
