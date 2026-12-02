import { createHash, randomUUID } from 'node:crypto';
import { expect, type Page } from '@playwright/test';
import JSZip from 'jszip';

export async function signupAndGenerate(page: Page, web: string, api: string) {
  for (const value of [web, api]) expect(value).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  const version: string = randomUUID(),
    email = version + '@example.test',
    password = 'Recipe!' + version;
  await page.goto(web + '/signup?lang=en');
  const signup = page.locator('form').filter({ has: page.locator('[name=confirmPassword]') });
  await signup.locator('[name=email]').fill(email);
  await signup.locator('[name=password]').fill(password);
  await signup.locator('[name=confirmPassword]').fill(password);
  await signup.locator('button[type=submit]').click();
  const cookies = async () =>
    (await page.context().cookies()).find((c) => c.name === 'vc_session' && c.domain === new URL(web).hostname);
  await expect.poll(async () => Boolean(await cookies())).toBe(true);
  const headers = { authorization: 'Bearer ' + (await cookies())!.value };
  const get = async (path: string) => {
    const response = await page.request.get(api + path, { headers, maxRedirects: 0 });
    expect(response.status()).toBe(200);
    return response.json();
  };
  const inbox = await page.request.get('http://127.0.0.1:3189/mail?to=' + encodeURIComponent(email));
  expect(inbox.status()).toBe(200);
  const links = (String((await inbox.json()).text).match(/https?:\/\/[^\s<>]+/g) ?? []).map((v) => new URL(v));
  const link = links.find((u) => u.origin === web && u.pathname === '/verify-email' && u.searchParams.has('token'));
  if (!link) throw Error('Missing local verification link');
  await page.goto(link.href);
  await page
    .locator('form')
    .filter({ has: page.locator('input[name=token]') })
    .locator('button[type=submit]')
    .click();
  await expect.poll(async () => Boolean((await get('/auth/me')).user.emailVerifiedAt)).toBe(true);
  const { organizations } = await get('/orgs');
  expect(organizations).toHaveLength(1);
  const org = '/orgs/' + organizations[0].id;
  const billing = await get(org + '/billing');
  expect(billing.plan.key).toBe('free');
  expect(billing.overrides).toHaveLength(0);
  const a = { version, factor: 3 };
  await page.goto(web + '/projects/new?lang=en');
  const form = page.locator('form.vc-new-project-form');
  await form
    .locator('textarea[name=prompt]')
    .fill('Build a Node calculator for version ' + version + ' using factor 3.');
  const chat = page.waitForResponse((r) => r.url() === web + '/api/chat' && r.request().method() === 'POST', {
    timeout: 60000,
  });
  await Promise.all([form.locator('button[type=submit]').click(), chat.then((r) => expect(r.status()).toBe(200))]);
  await expect(page).toHaveURL(/\/@[^/]+\/[^/?#]+/);
  const { projects } = await get(org + '/projects');
  expect(projects).toHaveLength(1);
  const project = projects[0];
  expect(project.sourceType).toBe('ai');
  expect(decodeURIComponent(new URL(page.url()).pathname.split('/').pop()!)).toBe(project.slug);
  const projectPath = '/projects/' + project.id;
  const owner = (await get('/auth/me')).user.id;
  const workspace =
    'ws-' +
    createHash('sha256')
      .update(project.id + ':' + owner)
      .digest('hex')
      .slice(0, 16);
  const verifyFiles = async (rule: typeof a) => {
    expect((await get(org + '/projects')).projects.map((row: { id: string }) => row.id)).toEqual([project.id]);
    const result = await get(projectPath + '/export/zip');
    const archive = await JSZip.loadAsync(result.archive.base64, { base64: true });
    expect(await archive.file('rule.json')?.async('nodebuffer')).toEqual(Buffer.from(JSON.stringify(rule)));
    expect(archive.file('server.cjs')).toBeTruthy();
    expect(archive.file('package.json')).toBeTruthy();
  };
  await expect(() => verifyFiles(a)).toPass({ timeout: 60000 });
  return { project: project.id as string, workspace, a, headers, verifyFiles };
}

export async function openRule(page: Page, ide: string, version: string) {
  await page.goto(ide + 'files');
  await page
    .locator('.bolt-file-tree-name:visible')
    .filter({ hasText: /^rule\.json$/ })
    .click();
  const pane = page
    .getByTestId('responsive-code-editor')
    .filter({ has: page.locator('.bolt-project-editor-toolbar-file').filter({ hasText: /^\/?rule\.json$/ }) });
  const editor = pane.locator('[data-editor-kind="monaco"] .view-lines:visible');
  await expect(editor).toContainText(version);
  return { pane, editor };
}

export async function saveRule(
  page: Page,
  ide: string,
  api: string,
  workspace: string,
  originalVersion: string,
  rule: { version: string; factor: number },
) {
  const { pane, editor } = await openRule(page, ide, originalVersion);
  const web = new URL(ide).origin;
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: web });
  await page.evaluate((text) => navigator.clipboard.writeText(text), JSON.stringify(rule));
  await editor.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('ControlOrMeta+v');
  await expect(editor).toContainText(rule.version);
  const savedBytes = JSON.stringify(rule);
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
}
