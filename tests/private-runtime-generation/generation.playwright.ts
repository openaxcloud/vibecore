import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';

// Standalone Playwright uses the same local kubeconfig guard as the private README recipe.
// eslint-disable-next-line no-restricted-imports
import { assertRecipeClusterName, assertRecipeKubeconfig } from '../../scripts/private-runtime-recipe/checks';
import { displayedWorkspace, placement, requirePlacement } from './capacity';
import { acceptance, completedFiles } from './contract';
import { projectIdePath } from '~/utils/project-url';

const web = 'http://127.0.0.1:5173';
const api = 'http://127.0.0.1:3001';

test('a new trial user generates and interacts with an application from their prompt', async ({ page }) => {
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

  const registration = await page.request.post(api + '/auth/register', {
    data: {
      email: nonce + '@local.test',
      password: randomUUID() + 'a9!',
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
});
