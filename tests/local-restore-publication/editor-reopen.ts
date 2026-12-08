import { createHash, randomUUID } from 'node:crypto';
import { chromium, expect, type Page } from '@playwright/test';

async function main() {
  const web = process.env.PLAYWRIGHT_BASE_URL ?? '';
  const api = process.env.SAAS_API_URL ?? '';

  for (const origin of [web, api]) {
    if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) {
      throw Error('Expected isolated loopback bench');
    }
  }

  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });

  try {
    const privateContext = async () => {
      const c = await browser.newContext({ serviceWorkers: 'block' });
      await c.route('**/*', (route) => {
        const url = new URL(route.request().url());

        if (
          ![api, web].includes(url.origin) ||
          url.pathname === '/api/chat' ||
          /^\/api\/models(?:\/|$)/.test(url.pathname)
        ) {
          return route.abort();
        }

        return route.continue();
      });

      return c;
    };

    const context = await privateContext();
    const account = randomUUID();
    const email = account + '@local.test';
    const password = 'Local!' + account;

    const register = await context.request.post(api + '/auth/register', {
      data: { email, password, name: 'Editor fixture' },
    });
    expect(register.ok()).toBe(true);

    const auth = await register.json();
    const headers = { authorization: 'Bearer ' + auth.token };

    const created = await context.request.post(api + '/orgs/' + auth.organization.id + '/projects', {
      headers,
      data: { name: 'Editor ' + account },
    });
    expect(created.ok()).toBe(true);

    const { project } = await created.json();
    const path = '/projects/' + project.id;
    const workspaceList = await context.request.get(api + path + '/workspaces', { headers });
    expect(workspaceList.ok()).toBe(true);

    let workspace = (await workspaceList.json()).workspaces[0];

    if (!workspace) {
      const response = await context.request.post(api + path + '/workspaces', {
        headers,
        data: { name: 'Editor', runtimeMode: 'remote-kubernetes' },
      });
      expect(response.ok()).toBe(true);
      workspace = (await response.json()).workspace;
    }

    const a = 'Original ' + randomUUID();
    const b = 'Révision ' + randomUUID() + '\n';

    const seed = await context.request.put(api + path + '/ide-state', {
      headers,
      data: { state: { files: { updatedAt: new Date().toISOString(), entries: [{ path: 'note.txt', content: a }] } } },
    });
    expect(seed.ok()).toBe(true);
    expect((await seed.json()).ideState.state.files.entries).toContainEqual(
      expect.objectContaining({ path: 'note.txt', content: a }),
    );
    await context.addCookies([{ name: 'vc_session', value: auth.token, url: web, httpOnly: true }]);

    const open = async (page: Page) => {
      await page.goto(web + path + '/ide?workspace=' + encodeURIComponent(workspace.id) + '&panel=files');
      await page
        .locator('.bolt-file-tree-name:visible')
        .filter({ hasText: /^note\.txt$/ })
        .click();

      const pane = page
        .getByTestId('responsive-code-editor')
        .filter({ has: page.locator('.bolt-project-editor-toolbar-file').filter({ hasText: /^\/?note\.txt$/ }) });

      const editor = pane.locator('[data-editor-kind="monaco"] .view-lines:visible');
      await editor.click();
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: web });

      return { pane, editor };
    };
    const exact = async (page: Page, expected: string) => {
      await page.evaluate((value) => navigator.clipboard.writeText(value), randomUUID());
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.press('ControlOrMeta+c');
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(expected);
    };

    const page = await context.newPage();
    const { pane, editor } = await open(page);
    await exact(page, a);
    console.log('Monaco A verified');
    await page.evaluate((value) => navigator.clipboard.writeText(value), b);
    await page.keyboard.press('ControlOrMeta+v');
    await expect(editor).toContainText(b.trim());

    const [ack] = await Promise.all([
      page.waitForResponse((r) => {
        if (
          r.request().method() !== 'PUT' ||
          r.url() !== api + '/api/runtime/workspaces/' + workspace.id + '/files/write'
        ) {
          return false;
        }

        const body = r.request().postDataJSON();

        return (
          body.path === 'note.txt' && body.content === b && r.request().headers()['x-vc-write-origin'] !== 'stream'
        );
      }),
      pane.locator('.bolt-project-editor-save-button').click(),
    ]);
    expect(ack.status()).toBe(204);
    expect(await ack.headerValue('x-vc-file-persistence')).toBe('manifest');

    const saved = await context.request.get(api + path + '/ide-state', { headers });
    expect(saved.ok()).toBe(true);

    const entries = (await saved.json()).ideState.state.files.entries.filter(
      (entry: { path: string }) => entry.path === 'note.txt',
    );
    expect(entries).toHaveLength(1);
    expect(Buffer.from(entries[0].content, entries[0].encoding ?? 'utf8')).toEqual(Buffer.from(b));
    await context.close();

    const fresh = await privateContext();
    const reopened = await fresh.newPage();
    await reopened.goto(web + '/login?lang=en');
    await reopened.locator('[name=email]').fill(email);
    await reopened.locator('[name=password]').fill(password);
    await reopened
      .locator('form')
      .filter({ has: reopened.locator('[name=password]') })
      .locator('button[type=submit]')
      .click();
    await expect(reopened).toHaveURL(web + '/dashboard');
    await open(reopened);
    await exact(reopened, b);
    console.log(
      JSON.stringify({
        file: 'note.txt',
        manualSave: ack.status(),
        persistence: 'manifest',
        exactFreshEditor: true,
        sha256: createHash('sha256').update(b).digest('hex'),
      }),
    );
  } finally {
    await browser.close();
  }
}
main().catch(() => {
  console.error('Local editor reopen check failed.');
  process.exitCode = 1;
});
