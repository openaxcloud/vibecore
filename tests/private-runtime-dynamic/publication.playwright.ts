import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

import { promisify } from 'node:util';
import { expect, test, type Page, type Browser } from '@playwright/test';
import JSZip from 'jszip';
import { assertRecipeClusterName } from '../../scripts/private-runtime-recipe/checks.js';
import { verifiedDeploymentWorkspace } from './deployment-workspace';
import { copyMainPublication } from './copy-publication';
import { checkLocalPublication } from './anonymous';
import { checkCalculation, observeSavedBytes, emittedOrigin, waitForWorkspaceCalculation } from './probe';
import { verifyLocalTarget } from '../../scripts/private-runtime-recipe/preview-republish-preflight';
import { verifyReopenedRule } from './reopen-saved-rule';

const web = 'http://127.0.0.1:5173',
  api = 'http://127.0.0.1:3001';
let receipt: Promise<void> | undefined;
test.afterEach(async () => {
  await receipt;
});

test('publish the saved server rule and compute anonymously', async ({ page }) => {
  await runRecipe(page);
});

test('reopen saved rule in a fresh authenticated editor', async ({ page, browser }) => {
  await runRecipe(page, browser);
});

test('reopen and republish the same saved server project', async ({ page, browser }) => {
  await runRecipe(page, browser, 'republish');
});

test('preview saved B then reopen and publish that same project locally', async ({ page, browser }) => {
  await runRecipe(page, browser, 'preview-republish');
});

async function runRecipe(page: Page, reopenBrowser?: Browser, mode?: 'republish' | 'preview-republish') {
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
  verifyLocalTarget(process.env);
  if (mode === 'preview-republish') {
    expect(process.env.GITHUB_SHA).toMatch(/^[a-f0-9]{40}$/);
    // The dedicated local API must be reachable before creating a fixture.
    const namespace = await kube('get', 'namespace', ns);
    expect(namespace.metadata.name).toBe(ns);
    expect(namespace.status.phase).toBe('Active');
  }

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
  await page.context().route('**/*', (route) => {
    const host = new URL(route.request().url()).hostname;
    return host === '127.0.0.1' || host === 'localhost' || host.endsWith('.localhost')
      ? route.continue()
      : route.abort();
  });
  const version = randomUUID(),
    a = { version: version + '-a', factor: 3 },
    b = { version: version + '-b', factor: 7 };
  const account = { email: version + '@local.test', password: 'OnlyLocal!' + version };
  const authResponse = await page.request.post(api + '/auth/register', {
    data: { ...account, name: 'Dynamic fixture' },
  });
  expect(authResponse.ok()).toBe(true);
  const auth = await authResponse.json(),
    headers = { authorization: 'Bearer ' + auth.token };
  const created = await page.request.post(api + '/orgs/' + auth.organization.id + '/projects', {
    headers,
    data: { name: 'Dynamic ' + version },
  });
  expect(created.ok()).toBe(true);
  const project = (await created.json()).project.id,
    projectApi = api + '/projects/' + project;
  const zip = new JSZip();
  zip.file('server.cjs', readFileSync(new URL('./server.cjs', import.meta.url)));
  zip.file('rule.json', JSON.stringify(a));
  zip.file(
    'package.json',
    JSON.stringify({
      name: 'dynamic-fixture',
      version: '1.0.0',
      scripts: { start: 'node server.cjs', dev: 'node server.cjs' },
    }),
  );
  expect(
    (
      await page.request.post(projectApi + '/files/import/zip', {
        headers,
        data: { zipBase64: await zip.generateAsync({ type: 'base64' }), replaceExisting: true },
      })
    ).ok(),
  ).toBe(true);
  await page.context().addCookies([{ name: 'vc_session', value: auth.token, url: web, httpOnly: true }]);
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
  await verifyService('workspace-' + workspace);
  let firstRelease: Awaited<ReturnType<typeof publishAndVerify>> | undefined;
  let firstDeployment: string | undefined;
  if (mode === 'preview-republish') {
    const first = await test.step('Publish A and read A without an account on loopback', () =>
      publishAndVerify(page, project, projectApi, headers, a, verifyService, { workspace }));
    firstRelease = first;
    firstDeployment = first.id;
    expect(firstDeployment).toBeTruthy();
    await test.info().attach('local-first-publication', {
      contentType: 'application/json',
      body: JSON.stringify({ project, deployment: firstDeployment, workspaceId: first.workspaceId, version: a.version, anonymousResponses: 2 }),
    });
  }
  await page.goto(ide + 'files');
  await page
    .locator('.bolt-file-tree-name:visible')
    .filter({ hasText: /^rule\.json$/ })
    .click();
  const pane = page
    .getByTestId('responsive-code-editor')
    .filter({ has: page.locator('.bolt-project-editor-toolbar-file').filter({ hasText: /^\/?rule\.json$/ }) });
  const editor = pane.locator('[data-editor-kind="monaco"] .view-lines:visible');
  await expect(editor).toContainText(a.version);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: web });
  await page.evaluate((text) => navigator.clipboard.writeText(text), JSON.stringify(b));
  await editor.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('ControlOrMeta+v');
  await expect(editor).toContainText(b.version);
  const savedBytes = JSON.stringify(b);
  const writeUrl = api + '/api/runtime/workspaces/' + workspace + '/files/write';
  let lastWrite: { pathMatch: boolean; contentMatch: boolean; nonStream: boolean; status: number } | undefined;
  const [ack] = await Promise.all([
    page
      .waitForResponse((r) => {
        const request = r.request();
        if (request.method() !== 'PUT' || r.url() !== writeUrl) return false;
        const body = request.postDataJSON();
        lastWrite = {
          pathMatch: body.path === 'rule.json',
          contentMatch: body.content === savedBytes,
          nonStream: request.headers()['x-vc-write-origin'] !== 'stream',
          status: r.status(),
        };
        return lastWrite.pathMatch && lastWrite.contentMatch && lastWrite.nonStream;
      })
      .catch((error) => {
        if (error instanceof Error && error.name === 'TimeoutError') {
          console.error('Save rule.json timed out', lastWrite ?? { matchingWriteResponse: false });
        }
        throw error;
      }),
    pane.locator('.bolt-project-editor-save-button').click(),
  ]);
  expect(ack.status()).toBe(204);
  expect(await ack.headerValue('x-vc-file-persistence')).toBe('manifest');
  if (reopenBrowser) {
    if (mode) {
      if (mode === 'preview-republish') {
        await test.step('Match the workspace and saved manifest to the original preview', async () => {
          const service = await kube('get', 'service', 'workspace-' + workspace);
          expect(service.spec.selector['vibecore.ai/project-id']).toBe(project);
          expect(service.spec.selector['vibecore.ai/workspace-id']).toBe(workspace);
          const response = await page.request.get(projectApi + '/ide-state', { headers, maxRedirects: 0 });
          expect(response.status()).toBe(200);
          const entries = (await response.json()).ideState.state.files.entries.filter(
            (entry: { path: string }) => entry.path === 'rule.json',
          );
          expect(entries).toHaveLength(1);
          expect(Buffer.from(entries[0].content, entries[0].encoding ?? 'utf8')).toEqual(Buffer.from(savedBytes));
          await checkCalculation(inspector, preview.origin, b.version, b.factor);
        });
      }
      await page.context().close();
      const savedSha256 = createHash('sha256').update(savedBytes).digest('hex');
      let secondRelease: Awaited<ReturnType<typeof publishAndVerify>> | undefined;
      const reopenedBytes = await verifyReopenedRule(reopenBrowser, project, account, savedBytes, async (reopened) => {
        await test.info().attach('authenticated-reopen', {
          contentType: 'application/json',
          body: JSON.stringify({ project, version: b.version, savedSha256, exactSavedBytes: true }),
        });
        const release =
          await test.step('Republish from the reopened editor and verify B anonymously on loopback', () =>
            publishAndVerify(reopened, project, projectApi, headers, b, verifyService, firstDeployment ? { workspace, previousDeployment: firstDeployment } : undefined));
        secondRelease = release;
        const deployment = release.id;
        if (firstDeployment) expect(deployment).not.toBe(firstDeployment);
        await test.info().attach('local-republication', {
          contentType: 'application/json',
          body: JSON.stringify({
            project,
            version: b.version,
            savedSha256,
            deployment,
            previousDeployment: firstDeployment,
            workspaceId: release.workspaceId,
            network: 'local',
            anonymousResponses: 2,
          }),
        });
      });
      if (mode === 'preview-republish') {
        if (!firstRelease || !secondRelease) throw Error('Both verified publications are required');
        const proof = {
          contract: 'preview-republish',
          commit: process.env.GITHUB_SHA,
          first: { ...firstRelease, version: a.version },
          second: { ...secondRelease, version: b.version },
          savedSha256,
          reopenedSha256: createHash('sha256').update(reopenedBytes).digest('hex'),
          savedVersion: true,
          podEndpointReady: true,
          anonymousResponses: 2,
          httpStatus: 200,
          exactCalculation: true,
          network: 'local',
        };
        mkdirSync('private-runtime-evidence', { recursive: true });
        writeFileSync('private-runtime-evidence/dynamic-publication.json', JSON.stringify(proof));
      }
    } else {
      await test.step('Authenticated reopen of saved rule in a fresh browser context', () =>
        verifyReopenedRule(reopenBrowser, project, account, savedBytes));
    }
    return;
  }
  const previewCheck = checkCalculation(inspector, preview.origin, b.version, b.factor);
  const inAgent = async (...args: string[]) =>
    (
      await exec(
        'kubectl',
        [
          '--kubeconfig',
          config,
          '--context',
          `kind-${ns}`,
          '-n',
          ns,
          'exec',
          'workspace-' + workspace,
          '-c',
          'workspace-agent',
          '--',
          ...args,
        ],
        { timeout: 15000, maxBuffer: 8192 },
      )
    ).stdout;
  const options = { headers, timeout: 15000, maxRedirects: 0 };
  const port = preview.hostname.match(/-(\d+)\.localhost$/)![1];
  receipt = Promise.all([
    previewCheck.then(
      () => true,
      () => false,
    ),
    observeSavedBytes(async () => {
      const r = await page.request.get(projectApi + '/ide-state', options);
      if (r.status() !== 200) throw Error();
      const entries = (await r.json()).ideState.state.files.entries.filter(
        (e: { path: string }) => e.path === 'rule.json',
      );
      return entries.length === 1 && entries[0].content === savedBytes;
    }),
    observeSavedBytes(async () => {
      const r = await page.request.get(writeUrl.replace(/write$/, 'read?path=rule.json'), options);
      if (r.status() !== 200) throw Error();
      const f = await r.json();
      return Buffer.from(f.content, f.encoding ?? 'utf8').equals(Buffer.from(savedBytes));
    }),
    observeSavedBytes(async () => (await inAgent('cat', '/workspace/rule.json')) === savedBytes),
    observeSavedBytes(async () => {
      const text = await inAgent(
        'node',
        '-e',
        "fetch(process.argv[1], { redirect: 'error' }).then(async r => { if (r.status !== 200) throw Error(); console.log(await r.text()); })",
        `http://127.0.0.1:${port}/compute?a=2&b=5`,
      );
      const value = JSON.parse(text);
      return value.version === b.version && value.result === 2 * b.factor + 5;
    }),
  ])
    .then(([previewMatched, manifest, runtimeFile, volume, calculator]) => {
      writeFileSync(
        'private-runtime-evidence/saved-preview.json',
        JSON.stringify({ previewMatched, manifest, runtimeFile, volume, calculator }),
      );
    })
    .catch(() => {
      console.warn('Saved preview receipt unavailable');
    });
  await previewCheck;
  await publishAndVerify(page, project, projectApi, headers, b, verifyService);
  writeFileSync(
    'private-runtime-evidence/dynamic-publication.json',
    JSON.stringify({
      commit: process.env.GITHUB_SHA,
      savedVersion: true,
      podEndpointReady: true,
      anonymousResponses: 2,
      httpStatus: 200,
      exactCalculation: true,
      network: 'local',
    }),
  );
}

async function publishAndVerify(
  page: Page,
  project: string,
  projectApi: string,
  headers: { authorization: string },
  b: { version: string; factor: number },
  verifyService: (name: string) => Promise<void>,
  target?: { workspace: string; previousDeployment?: string },
) {
  const previousDeployment = target?.previousDeployment;
  await page.locator('.bolt-project-publish-button').click();
  const submit = async () => {
    await page.getByTestId('publication-republier').click();
    if (previousDeployment) return; // Overview submits redeploy directly when a release exists.
    const form = page.locator('form').filter({ has: page.locator('input[name=provider]') });
    await form.locator('details > summary').first().click();
    await form.locator('input[name=deployModeOverride][value=server]').check();
    await form.getByRole('button', { name: /^(Publish|Publier)$/ }).click();
  };
  type Deployment = { id: string; workspaceId?: string | null; projectId: string; provider: string; status: string; url: string };
  const listDeployments = async (): Promise<Deployment[]> => {
    const res = await page.request.get(projectApi + '/deployments', { headers });
    expect(res.ok()).toBe(true);
    return (await res.json()).deployments;
  };
  const existingIds = new Set((await listDeployments()).map((row) => row.id));
  if (previousDeployment) expect([...existingIds]).toEqual([previousDeployment]);
  const [submitted] = await Promise.all([
    page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url() === web + '/api/projects/' + project + '/ide-panel/deployments',
    ),
    submit(),
  ]);
  let reportedPrevious: string | undefined;
  if (previousDeployment) {
    const request = submitted.request();
    const body = new Response(new Uint8Array(request.postDataBuffer()!), {
      headers: { 'content-type': request.headers()['content-type'] },
    });
    const form = await body.formData();
    expect(form.get('intent')).toBe('redeploy');
    const source = form.get('deploymentId');
    expect(source).toBe(previousDeployment);
    if (typeof source === 'string') reportedPrevious = source;
  }
  expect(submitted.ok()).toBe(true);
  expect((await submitted.json()).ok).toBe(true);
  let projectId: string | undefined;
  let reportedUrl = '';
  let reportedWorkspace: string | null | undefined;
  let id = '',
    origin = '',
    status = '';
  await expect
    .poll(
      async () => {
        const candidates = (await listDeployments()).filter(
          (item) => item.projectId === project && item.provider === 'server' && !existingIds.has(item.id),
        );
        if (!candidates.length) return false;
        expect(candidates, 'one new server deployment for the submitted project').toHaveLength(1);
        const [row] = candidates;
        if (id) expect(row.id).toBe(id);
        id = row.id;
        status = row.status;
        if (['FAILED', 'CANCELED'].includes(status)) return true;
        if (status !== 'READY') return false;
        projectId = row.projectId;
        reportedWorkspace = row.workspaceId;
        origin = emittedOrigin(row.url, id);
        reportedUrl = row.url.trim();
        return true;
      },
      { timeout: 120000 },
    )
    .toBe(true);
  expect(status).toBe('READY');
  const workspaceId = target ? verifiedDeploymentWorkspace(reportedWorkspace, target.workspace) : undefined;
  await verifyService('app-' + id);
  const copiedUrl = previousDeployment ? await copyMainPublication(page, reportedUrl) : undefined;
  await checkLocalPublication(origin, b.version, b.factor, 3020, copiedUrl);
  return { id, projectId, workspaceId, previousDeployment: reportedPrevious };
}
