import { execFile } from 'node:child_process';

import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import { openRule, saveRule, signupAndGenerate } from './project';
import { assertRecipeClusterName, assertRecipeKubeconfig } from '../../scripts/private-runtime-recipe/checks.js';
import { checkLocalPublication } from '../private-runtime-dynamic/anonymous';
import { checkCalculation, emittedOrigin, waitForWorkspaceCalculation } from '../private-runtime-dynamic/probe';

const web = 'http://127.0.0.1:5173',
  api = 'http://127.0.0.1:3001';
test('confirmed Free user generates, runs, saves, reopens and publishes one project', async ({
  page: initialPage,
  browser,
}) => {
  expect(process.env.PRIVATE_RECIPE_GENERATED).toBe('1');
  let page = initialPage;
  test.setTimeout(300_000);
  const ns = process.env.PRIVATE_RUNTIME_RECIPE_ID ?? '';
  assertRecipeClusterName(ns);
  expect(process.env.RUNTIME_API_E2E_NAMESPACE).toBe(ns);
  const config = process.env.KUBECONFIG;
  if (!config) throw Error('Isolated recipe kubeconfig required');
  const exec = promisify(execFile);
  const kube = async (...args: string[]) =>
    JSON.parse(
      (
        await exec('kubectl', ['--kubeconfig', config, '--context', `kind-${ns}`, '-n', ns, ...args, '-o', 'json'], {
          timeout: 15000,
        })
      ).stdout,
    );
  assertRecipeKubeconfig(
    JSON.parse(
      (await exec('kubectl', ['--kubeconfig', config, 'config', 'view', '--raw', '-o', 'json'], { timeout: 10000 }))
        .stdout,
    ),
    ns,
  );
  async function verifyService(name: string) {
    const service = await kube('get', 'service', name);
    const selector = Object.entries(service.spec.selector ?? {})
      .map(([key, value]) => key + '=' + value)
      .join(',');
    expect(selector.length).toBeGreaterThan(0);
    await expect
      .poll(
        async () => {
          const pods = await kube('get', 'pods', '-l', selector);
          const ready = new Set(
            pods.items
              .filter((pod: { status: { conditions?: { type: string; status: string }[] } }) =>
                pod.status.conditions?.some((condition) => condition.type === 'Ready' && condition.status === 'True'),
              )
              .map((pod: { metadata: { uid: string } }) => pod.metadata.uid),
          );
          const slices = await kube('get', 'endpointslices', '-l', 'kubernetes.io/service-name=' + name);
          return slices.items.some(
            (slice: { endpoints: { conditions: { ready?: boolean }; targetRef?: { uid?: string } }[] }) =>
              slice.endpoints.some(
                (endpoint) => endpoint.conditions.ready === true && ready.has(endpoint.targetRef?.uid),
              ),
          );
        },
        { timeout: 30000 },
      )
      .toBe(true);
  }
  const restrictBrowser = (ctx: import('@playwright/test').BrowserContext) =>
    ctx.route('**/*', (route) => {
      const host = new URL(route.request().url()).hostname;
      return host === '127.0.0.1' || host === 'localhost' || host.endsWith('.localhost')
        ? route.continue()
        : route.abort();
    });
  await restrictBrowser(page.context());
  const { project, workspace: projectWorkspace, a, headers, verifyFiles } = await signupAndGenerate(page, web, api);
  const b = { version: a.version + '-b', factor: 7 };
  const projectApi = api + '/projects/' + project;
  const ide = web + '/projects/' + project + '/ide?panel=';
  await page.goto(ide + 'preview');
  const run = page.getByTestId('button-run-stop');
  await expect(run).toBeVisible();
  if ((await run.innerText()).trim() === 'Stop') await run.click();
  await expect(run).toHaveText('Run');
  await run.click();
  const frame = page.locator('iframe[title="preview"]:visible');
  await expect(frame).toHaveAttribute('src', /^http:\/\/ws-[a-z0-9-]+-\d+\.localhost:3020\//, { timeout: 90000 });
  const inspector = await page.context().newPage();
  const preview = await waitForWorkspaceCalculation(inspector, frame, a.version, a.factor);
  const workspace = preview.hostname.replace(/-\d+\.localhost$/, '');
  expect(workspace).toBe(projectWorkspace);
  await verifyService('workspace-' + workspace);
  await saveRule(page, ide, api, workspace, a.version, b);
  await checkCalculation(inspector, preview.origin, b.version, b.factor);
  await verifyFiles(b);
  const fresh = await browser.newContext({
    storageState: {
      cookies: (await page.context().cookies()).filter(
        (c) => c.domain === new URL(web).hostname && c.name === 'vc_session',
      ),
      origins: [],
    },
    serviceWorkers: 'block',
  });
  try {
    await restrictBrowser(fresh);
    await page.close();
    page = await fresh.newPage();
    await openRule(page, ide, b.version);
    await page.locator('.bolt-project-publish-button').click();
    await page.getByTestId('publication-republier').click();
    const form = page.locator('form').filter({ has: page.locator('input[name=provider]') });
    await form.locator('details > summary').first().click();
    await form.locator('input[name=deployModeOverride][value=server]').check();
    await form.getByRole('button', { name: /^(Publish|Publier)$/ }).click();
    let id = '',
      origin = '',
      status = '';
    await expect
      .poll(
        async () => {
          const res = await page.request.get(projectApi + '/deployments', { headers, maxRedirects: 0 });
          expect(res.ok()).toBe(true);
          const row = (await res.json()).deployments.find((item: { provider: string }) => item.provider === 'server');
          status = row?.status ?? '';
          if (['FAILED', 'CANCELED'].includes(status)) return true;
          if (status !== 'READY') return false;
          id = row.id;
          origin = emittedOrigin(row.url, id);
          return true;
        },
        { timeout: 120000 },
      )
      .toBe(true);
    expect(status).toBe('READY');
    await verifyService('app-' + id);
    await checkLocalPublication(origin, b.version, b.factor);
  } finally {
    await fresh.close();
  }
});
