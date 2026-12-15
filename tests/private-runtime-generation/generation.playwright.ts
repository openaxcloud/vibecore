import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { expect, test, type Page } from '@playwright/test';

// Standalone Playwright uses the same local kubeconfig guard as the private README recipe.
// eslint-disable-next-line no-restricted-imports
import { assertRecipeClusterName, assertRecipeKubeconfig } from '../../scripts/private-runtime-recipe/checks';
import { checkReopenedPreview } from './reopened-preview';
import { requirePublicationAuthority } from './publication-handoff';
import { displayedWorkspace, placement, requirePlacement } from './capacity';
import { acceptance, completedFiles, editableSource, projectRelativePath } from './contract';
import { projectIdePath } from '~/utils/project-url';

const web = 'http://127.0.0.1:5173';
const api = 'http://127.0.0.1:3001';

test('a new trial user generates and interacts with an application from their prompt', async ({ page, browser }) => {
  const oracle = acceptance(process.env);
  const ns = process.env.PRIVATE_RUNTIME_RECIPE_ID ?? '';
  assertRecipeClusterName(ns);
  assert.equal(process.env.RUNTIME_API_E2E_NAMESPACE, ns);

  const config = process.env.KUBECONFIG;
  assert(config);

  const { stdout } = await promisify(execFile)(
    'kubectl',
    ['--kubeconfig', config, 'config', 'view', '--raw', '-o', 'json'],
    { timeout: 5000 },
  );
  assertRecipeKubeconfig(JSON.parse(stdout), ns);

  const nonce = randomUUID();

  const account = { email: nonce + '@local.test', password: randomUUID() + 'a9!' };

  const registration = await page.request.post(api + '/auth/register', {
    data: {
      ...account,
      name: 'Generation trial',
      organizationName: nonce,
    },
  });
  expect(registration.ok()).toBe(true);

  const { token, organization } = await registration.json();
  await page.context().addCookies([{ name: 'vc_session', value: token, url: web, httpOnly: true, sameSite: 'Lax' }]);

  const headers = { authorization: 'Bearer ' + token };

  async function files(project: string) {
    const res = await page.request.get(api + '/projects/' + encodeURIComponent(project) + '/files', { headers });
    assert(res.ok(), 'Cannot read persisted project inventory');

    const rows: { path: string; sizeBytes: number }[] = (await res.json()).files;
    assert(Array.isArray(rows));

    return rows;
  }
  await page.goto(web + '/projects/new');
  await page.getByLabel('Describe your idea').fill(oracle.prompt);

  let project = '';
  let workspace = '';
  let attempted = false;
  let rejectBlocked!: (reason: Error) => void;

  const blocked = new Promise<never>((_, reject) => {
    rejectBlocked = reject;
  });

  let baseline: Set<string> | undefined;

  // Hold the first real request just long enough to inventory the project before the model writes.
  await page.route(web + '/api/chat', async (route) => {
    if (attempted) {
      await route.abort();
      return;
    }

    attempted = true;

    let diagnostic = 'Invalid trial request or project inventory';

    try {
      const body = route.request().postDataJSON();
      assert(!baseline && typeof body.projectId === 'string' && body.projectId);
      assert(
        body.messages?.some(
          (m: { role: string; content: string }) => m.role === 'user' && m.content.includes(oracle.prompt),
        ),
      );
      project = body.projectId;
      baseline = new Set((await files(project)).map((f) => f.path));

      const details = await page.request.get(api + '/projects/' + encodeURIComponent(project), { headers });
      assert(details.ok());

      const record = (await details.json()).project;
      assert(record.id === project && record.organizationId === organization.id);

      const idePath = projectIdePath({ ...record, organizationSlug: organization.slug });
      const badge = page.locator('.bolt-project-statusbar-workspace');

      const readDisplayed = async () => {
        const ids = await badge.evaluateAll((nodes) => nodes.map((el) => el.getAttribute('data-workspace-id')));
        return displayedWorkspace(page.url(), web, idePath, ids);
      };

      await requirePlacement(async () => {
        const current = await readDisplayed();

        if (!current) {
          return 'pending';
        }

        if (workspace && workspace !== current) {
          return 'unavailable';
        }

        workspace = current;

        const { stdout: fields } = await promisify(execFile)(
          'kubectl',
          [
            '--kubeconfig',
            config,
            '--context',
            'kind-' + ns,
            '-n',
            ns,
            'get',
            'pod',
            'workspace-' + workspace,
            '--ignore-not-found',
            '--request-timeout=2s',
            '-o',
            'jsonpath={.status.conditions[?(@.type=="PodScheduled")].status}|{.status.conditions[?(@.type=="PodScheduled")].reason}|{.status.conditions[?(@.type=="Ready")].status}|{.status.phase}',
          ],
          { timeout: 3000, maxBuffer: 4096 },
        );

        return (await readDisplayed()) === workspace ? placement(fields) : 'unavailable';
      }).catch((error) => {
        diagnostic = error.message;
        throw error;
      });
    } catch {
      rejectBlocked(new Error(diagnostic));
      await route.abort();

      return;
    }
    await route.continue();
  });

  const [chat] = await Promise.all([
    Promise.race([
      blocked,
      page.waitForResponse((r) => r.url() === web + '/api/chat' && r.request().method() === 'POST', {
        timeout: 90_000,
      }),
    ]),
    page.getByRole('button', { name: 'Create project' }).click(),
  ]);
  assert(chat.ok() && baseline);

  const generated = completedFiles(await chat.text(), baseline);
  await expect
    .poll(async () => (await files(project)).some((f) => f.sizeBytes > 0 && generated.has(f.path)), { timeout: 60_000 })
    .toBe(true);

  const runtime = api + '/api/runtime/workspaces/' + workspace;
  await expect
    .poll(
      async () => {
        const response = await page.request.get(runtime + '/status', { headers });

        if (!response.ok()) {
          return false;
        }

        const s = await response.json();

        return (
          s.id === workspace &&
          s.runtimeMode === 'remote-kubernetes' &&
          s.status === 'running' &&
          s.metadata?.managerWorkspace?.projectId === project &&
          s.metadata.managerWorkspace.status === 'RUNNING'
        );
      },
      { timeout: 90_000 },
    )
    .toBe(true);
  await page.getByRole('button', { name: 'Switch to Preview tab', exact: true }).click();

  const run = page.getByTestId('button-run-stop');
  await expect(run).toHaveText(/^(Run|Stop)$/);

  if ((await run.innerText()).trim() === 'Run') {
    await run.click();
  }

  const iframe = page.locator('iframe[title="preview"]:visible');
  await expect
    .poll(
      async () => {
        const src = await iframe.getAttribute('src', { timeout: 2000 }).catch(() => null);

        if (!src) {
          return false;
        }

        const ports = await page.request.get(runtime + '/ports', { headers });

        if (!ports.ok()) {
          return false;
        }

        return (await ports.json()).some(
          (p: { port: number; serving: boolean; processId?: string }) =>
            p.serving === true &&
            !!p.processId &&
            new URL(src, web).origin === 'http://' + workspace + '-' + p.port + '.localhost:3020',
        );
      },
      { timeout: 90_000 },
    )
    .toBe(true);

  const app = iframe.contentFrame();
  await expect(app.getByText(oracle.before, { exact: true })).toBeVisible();
  await expect(app.getByText(oracle.after, { exact: true })).toHaveCount(0);
  await app.getByRole('button', { name: oracle.button, exact: true }).click();
  await expect(app.getByText(oracle.after, { exact: true })).toBeVisible();

  // Continue in memory on the same account, project and workspace before teardown.
  const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

  let source: { path: string; text: string; hash: string } | undefined;

  for (const { path, sizeBytes } of await files(project)) {
    if (!generated.has(path) || sizeBytes <= 0 || !projectRelativePath(path)) {
      continue;
    }

    const result = await page.request.get(runtime + '/files/read?path=' + encodeURIComponent(path), { headers });
    assert(result.ok());

    const file = await result.json();
    const bytes = Buffer.from(file.content, file.encoding ?? 'utf8');
    const text = bytes.toString('utf8');

    if (Buffer.from(text).equals(bytes) && editableSource(path, text, oracle.after)) {
      source = { path, text, hash: digest(bytes) };
      break;
    }
  }

  assert(source, 'No newly generated UTF-8 file contains the editable output label exactly once');

  const { path, text, hash } = source;
  const changedLabel = oracle.after + ' saved-' + nonce.slice(0, 8);
  const edited = text.replace(oracle.after, () => changedLabel);
  const editedHash = digest(Buffer.from(edited));

  async function openSource(tab: Page, expectedHash: string) {
    await tab.goto(web + '/projects/' + encodeURIComponent(project) + '/ide?panel=files');
    await expect(tab.locator('.bolt-project-statusbar-workspace')).toHaveAttribute('data-workspace-id', workspace);

    const parts = path.split('/');

    for (let i = 1; i <= parts.length; i++) {
      const fullPath = '/home/project/' + parts.slice(0, i).join('/');
      const row = tab.locator('.bolt-file-tree-node[title="' + fullPath + '"]:visible');

      if (i === parts.length || (await row.getAttribute('aria-expanded')) === 'false') {
        await row.click();
      }
    }

    const pane = tab.getByTestId('responsive-code-editor');
    const fileLabel = pane.locator('.bolt-project-editor-toolbar-file');
    await expect.poll(async () => (await fileLabel.textContent())?.replace(/^\//, '') === path).toBe(true);

    const editor = pane.locator('[data-editor-kind="monaco"] .view-lines:visible');
    await tab.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: web });
    await editor.click();
    await tab.evaluate(() => navigator.clipboard.writeText(''));
    await tab.keyboard.press('ControlOrMeta+a');
    await tab.keyboard.press('ControlOrMeta+c');
    await expect
      .poll(async () => digest(Buffer.from(await tab.evaluate(() => navigator.clipboard.readText()))))
      .toBe(expectedHash);

    return pane;
  }

  const iframeOrigin = await iframe.getAttribute('src');
  assert(iframeOrigin);

  const pane = await openSource(page, hash);
  await page.evaluate((value) => navigator.clipboard.writeText(value), edited);
  await page.keyboard.press('ControlOrMeta+v');

  const [write] = await Promise.all([
    page.waitForResponse((r) => {
      if (r.url() !== runtime + '/files/write' || r.request().method() !== 'PUT') {
        return false;
      }

      const body = r.request().postDataJSON();

      return body.path === path && body.content === edited && r.request().headers()['x-vc-write-origin'] !== 'stream';
    }),
    pane.locator('button.bolt-project-editor-save-button').click(),
  ]);
  expect(write.status()).toBe(204);
  expect(await write.headerValue('x-vc-file-persistence')).toBe('manifest');

  const fresh = await browser.newContext({ locale: 'en-US', serviceWorkers: 'block' });

  try {
    await fresh.route(web + '/api/chat', (route) => route.abort());

    const tab = await fresh.newPage();
    await tab.goto(web + '/login?lang=en');
    await tab.locator('[name=email]').fill(account.email);
    await tab.locator('[name=password]').fill(account.password);
    await tab
      .locator('form')
      .filter({ has: tab.locator('[name=password]') })
      .locator('button[type=submit]')
      .click();
    await expect(tab).toHaveURL((url) => url.origin === web && url.pathname === '/dashboard');
    await openSource(tab, editedHash);
    await tab.getByRole('button', { name: 'Switch to Preview tab', exact: true }).click();

    const reopened = tab.locator('iframe[title="preview"]:visible');
    await expect
      .poll(async () => {
        const src = await reopened.getAttribute('src');
        return !!src && new URL(src, web).origin === new URL(iframeOrigin, web).origin;
      })
      .toBe(true);

    await checkReopenedPreview(tab, reopened.contentFrame(), {
      editor: new URL('/projects/' + encodeURIComponent(project) + '/ide', web),
      workspace, button: oracle.button, before: oracle.before, a: oracle.after, b: changedLabel,
    });
    requirePublicationAuthority(process.env.VC_TRIAL_PUBLICATION);
  } finally {
    await fresh.close();
  }
});
