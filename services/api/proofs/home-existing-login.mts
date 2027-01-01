/*
 * From repository root after react-router build:
 * env -i PATH="$PATH" HOME="$HOME" NODE_ENV=test CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium node_modules/.bin/tsx services/api/proofs/home-existing-login.mts
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect, type Page } from '@playwright/test';
import { createTotpCode } from '@vibecore/auth';

assert.equal(process.env.NODE_ENV, 'test');
assert(!process.env.DATABASE_URL);
assert(!Object.keys(process.env).some((key) => /_API_KEY$|_PROVIDER_KEY$|_SERVICE_URL$/.test(key)));

const host = '127.0.0.1';
const baseURL = 'http://127.0.0.1:45173';
const admin = 'platform@example.com';
process.env.PLATFORM_ADMIN_EMAILS = admin;
process.env.ADMIN_MFA_REQUIRED = 'true';

const root = await mkdtemp(join(tmpdir(), 'home-login-'));
process.env.PROJECT_STORAGE_DIR = root;

const { buildApiApp } = await import('../src/app.js');
const fixtures = await import('../src/tests/test-api-store.js');
const { projectIdePath } = await import('../../../app/utils/project-url.js');
const store = new fixtures.TestApiStore();

const api = await buildApiApp({
  store,
  emailProvider: {
    async send() {
      /* Local test delivery only. */
    },
  },
});

const apiURL = await api.listen({ host, port: 0 });

const web = spawn('node_modules/.bin/react-router-serve', ['build/server/index.js'], {
  env: {
    PATH: process.env.PATH,
    NODE_ENV: 'production',
    HOST: host,
    PORT: '45173',
    SAAS_API_URL: apiURL,
    ADMIN_MFA_REQUIRED: 'true',
  },
  stdio: 'ignore',
});

async function journey(page: Page, enrollment: boolean) {
  const email = enrollment ? admin : 'reader@example.com';
  const password = 'Local-Recipe-123!';
  const idea = enrollment ? 'Carnet de recettes pour la famille' : 'Carnet de recettes avec recherche par ingrédient';

  const registered = await api.inject({
    method: 'POST',
    url: '/auth/register',
    payload: { email, password, name: 'Test User', organizationName: enrollment ? 'Platform Org' : 'Reader Org' },
  });
  assert.equal(registered.statusCode, 201);

  const { organization, verificationToken } = registered.json();

  const verified = await api.inject({
    method: 'POST',
    url: '/auth/verify-email',
    payload: { token: verificationToken },
  });
  assert.equal(verified.statusCode, 200);
  assert.equal(Boolean((await store.findUserByEmail(email))?.platformAdmin), enrollment);

  const projects = () => store.listProjects(organization.id, { includeArchived: true });
  assert.equal((await projects()).length, 0);

  let posts = 0;
  page.on('request', (r) => {
    if (r.method() === 'POST' && new URL(r.url()).pathname.startsWith('/projects/new')) {
      posts++;
    }
  });
  await page.context().route('**/*', (route) => {
    const url = new URL(route.request().url());
    return url.origin === baseURL && !/^\/api\/(chat|agent|llm|generate|models)/.test(url.pathname)
      ? route.continue()
      : route.abort();
  });
  await page.goto('/');

  const field = page.getByPlaceholder(/Describe your app idea|Décrivez votre idée/i).first();
  await expect(async () => {
    await field.fill(idea);
    await expect(field).toHaveValue(idea, { timeout: 1000 });
  }).toPass({ timeout: 30000 });
  await page
    .getByRole('button', { name: /^(Build now|Créer maintenant)$/i })
    .first()
    .click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /Build the full app|Créer l.application complète/i })
    .click();
  await expect(page).toHaveURL(baseURL + '/login?returnTo=%2Fprojects%2Fnew', { timeout: 30000 });
  await page.locator('input[name=email]').fill(email);

  const pass = page.locator('input[name=password]');
  await pass.fill(password);
  await pass.press('Enter');

  if (enrollment) {
    await expect(page).toHaveURL(baseURL + '/mfa-setup?returnTo=%2Fprojects%2Fnew', { timeout: 20000 });

    const reauth = page.getByTestId('mfa-reauth-password');
    const secret = page.getByTestId('mfa-setup-secret');
    await expect(reauth.or(secret)).toBeVisible();

    if (await reauth.isVisible()) {
      await reauth.fill(password);
      await reauth.press('Enter');
    }

    await expect(secret).toBeVisible();

    const code = page.getByTestId('mfa-setup-code');
    await code.fill(createTotpCode(await secret.innerText()));
    await code.press('Enter');
    await expect(page.getByTestId('mfa-setup-complete')).toBeVisible({ timeout: 15000 });
    assert.equal((await store.findUserByEmail(email))?.mfaEnabled, true);
    assert.equal((await projects()).length, 0);
    assert.equal(posts, 0);
    await page.getByTestId('mfa-setup-complete').locator('a[href="/projects/new"]').click();
  }

  await page.waitForURL(/\/@[^/]+\/carnet-de-recettes/, { timeout: 45000 });

  const [project] = await projects();
  const canonical = baseURL + projectIdePath({ ...project, organizationSlug: organization.slug });
  await expect(page).toHaveURL(canonical);

  async function check() {
    assert.deepEqual(
      (await projects()).map((p) => p.id),
      [project.id],
    );
    assert.equal(posts, 1);
    assert.equal(await page.evaluate(() => sessionStorage.getItem('pendingAppDescription')), null);

    const state = (await store.getProjectIdeState(project.id))?.state as {
      chat?: { pendingPrompt?: { prompt: string }; firstProjectIdea?: { offset: number } };
    };
    assert.ok(state.chat?.firstProjectIdea);
    assert.equal(state.chat.pendingPrompt?.prompt.slice(state.chat.firstProjectIdea.offset), idea);
  }
  await check();
  await page.reload();
  await expect(page).toHaveURL(canonical);
  await check();
  await page.goBack();
  await expect(page).not.toHaveURL(canonical);
  await page.waitForLoadState('load');
  await page.waitForTimeout(3000);
  await check();
  console.log(
    enrollment ? 'PASS enrollment' : 'PASS existing',
    'one POST, same project and prompt after reload and back',
  );
}

let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;

try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH });
  await expect
    .poll(
      async () => {
        assert.equal(web.exitCode, null);
        return fetch(baseURL).then(
          (r) => r.ok,
          () => false,
        );
      },
      { timeout: 30000 },
    )
    .toBe(true);

  for (const enrollment of [false, true]) {
    const page = await browser.newPage({ baseURL, serviceWorkers: 'block' });
    console.log(enrollment ? 'START enrollment' : 'START existing');
    await journey(page, enrollment);
    await page.context().close();
  }
} finally {
  await browser?.close();

  // The SSR process can retain timers after its HTTP listener closes.
  if (web.exitCode === null && web.signalCode === null) {
    const exited = new Promise<void>((resolve) => web.once('exit', () => resolve()));
    web.kill();

    const deadline = setTimeout(() => web.kill('SIGKILL'), 3000);
    await exited;
    clearTimeout(deadline);
  }

  await api.close();
  await rm(root, { recursive: true, force: true });
}
