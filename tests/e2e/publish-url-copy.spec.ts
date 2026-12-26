import { expect, test, type Page } from '@playwright/test';

const api = process.env.SAAS_API_URL ?? 'http://127.0.0.1:3001';
const longHost = `${'a'.repeat(63)}.${'b'.repeat(63)}.example.test`;
const token = 'synthetic-verification-token-'.repeat(5);

const deployment = {
  id: 'synthetic-ready',
  provider: 'static',
  status: 'READY',
  environment: 'preview',
  url: `https://${longHost}`,
  productionUrl: `https://${longHost}`,
  createdAt: '2026-10-26T10:00:00.000Z',
  logs: ['Synthetic build completed.', 'Synthetic URL ready; no provider was contacted.'],
  rollbackUnavailableReason: 'Synthetic layout fixture',
};

async function fixture(
  page: Page,
  baseURL: string,
  history: boolean,
  receipt?: { posts: number; id?: string; status: string; refreshed: boolean; includeB?: boolean },
) {
  const email = `publish-layout-${Date.now()}-${Math.random().toString(36).slice(2)}@local.test`;

  const registration = await page.request.post(`${api}/auth/register`, {
    data: {
      email,
      password: 'Password123!',
      name: 'Publish layout fixture',
    },
  });
  expect(registration.ok()).toBe(true);

  const auth = await registration.json();

  const created = await page.request.post(`${api}/orgs/${auth.organization.id}/projects`, {
    headers: { authorization: `Bearer ${auth.token}` },
    data: { name: 'Isolated Publish layout' },
  });
  expect(created.ok()).toBe(true);

  const project = (await created.json()).project;
  await page.context().addCookies([
    { name: 'vc_session', value: auth.token, url: baseURL, httpOnly: true, sameSite: 'Lax' },
    { name: 'vibecore-lang', value: 'en', url: baseURL },
  ]);

  const headers = { authorization: `Bearer ${auth.token}` };

  const conversationResponse = await page.request.post(`${api}/projects/${project.id}/ai/conversations`, {
    headers,
    data: { title: 'Publish layout' },
  });
  expect(conversationResponse.ok()).toBe(true);

  const { conversation } = await conversationResponse.json();

  const transcript = await page.request.put(
    `${api}/projects/${project.id}/ai/conversations/${conversation.id}/transcript`,
    {
      headers,
      data: { messages: [{ clientId: 'layout-ready', role: 'user', content: 'Synthetic Publish layout shell ready' }] },
    },
  );
  expect(transcript.ok()).toBe(true);

  const state = await page.request.put(`${api}/projects/${project.id}/ide-state`, {
    headers,
    data: { state: { chat: { metadata: { aiConversationId: conversation.id } } } },
  });
  expect(state.ok()).toBe(true);

  const blockedMutations: string[] = [];
  await page.route('**/*', async (route) => {
    const req = route.request(),
      url = new URL(req.url());

    if (!['localhost', '127.0.0.1'].includes(url.hostname)) {
      await route.abort();
      return;
    }

    if (receipt && url.pathname === `/api/projects/${project.id}/ide-panel/deployments` && req.method() === 'POST') {
      receipt.posts++;
      await route.fulfill({ json: { ok: true, deploymentId: receipt.id } });

      return;
    }

    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method())) {
      blockedMutations.push(`${req.method()} ${url.pathname}`);
      await route.abort();

      return;
    }

    const panel = url.pathname.split('/').at(-1);

    if (
      url.pathname.startsWith(`/api/projects/${project.id}/ide-panel/`) &&
      ['deployments', 'domains'].includes(panel!)
    ) {
      const data =
        panel === 'domains'
          ? {
              domains: [
                {
                  id: 'synthetic-domain',
                  domain: longHost,
                  verificationToken: token,
                  createdAt: '2026-10-26T10:00:00.000Z',
                  sslStatus: 'pending',
                  wildcardEnabled: true,
                  redirectWww: true,
                },
              ],
              deployments: history ? [deployment] : [],
            }
          : {
              deployments: receipt
                ? [
                    { ...deployment, provider: 'fixture' },
                    ...(receipt.posts || receipt.includeB
                      ? [
                          {
                            ...deployment,
                            id: 'current',
                            url: 'https://new.example.test',
                            status: receipt.status,
                            environment: 'production',
                          },
                        ]
                      : []),
                  ]
                : history
                  ? [deployment]
                  : [],
              gitCommits: [],
              connections: [],
              selectedWorkspaceId: url.searchParams.get('workspaceId') ?? '',
              workspaceId: url.searchParams.get('workspaceId') ?? '',
              providerAvailability: [],
            };

      if (receipt?.posts && panel === 'deployments') {
        receipt.refreshed = true;
      }

      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ panel, project, status: 'ok', data }),
      });

      return;
    }

    await route.continue();
  });

  return { projectId: project.id as string, email, blockedMutations };
}

for (const language of ['en', 'fr']) {
  test(`clipboard refused then retry ${language} at320`, async ({ page, baseURL }, info) => {
    test.setTimeout(60000);
    await page.setViewportSize({ width: 320, height: 900 });
    await page.addInitScript(() => {
      (window as any).__clipboardWrites = [];
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (value: string) => {
            (window as any).__clipboardWrites.push(value);

            if ((window as any).__clipboardWrites.length === 1) {
              throw new DOMException('Synthetic clipboard denial', 'NotAllowedError');
            }
          },
        },
      });
    });

    const { projectId, blockedMutations } = await fixture(page, baseURL!, true);
    await page.context().addCookies([{ name: 'vibecore-lang', value: language, url: baseURL! }]);
    await page.goto(`/projects/${projectId}/ide?panel=deployments`, { waitUntil: 'domcontentloaded' });

    const host = page.locator('.bolt-project-deploy-tool');
    await expect(host).toBeVisible({ timeout: 45000 });
    await page
      .locator('.bolt-user-message-bubble')
      .filter({ hasText: 'Synthetic Publish layout shell ready' })
      .first()
      .waitFor({ state: 'attached' });

    await expect(host.getByTestId('publication-pastille')).toHaveText(language === 'en' ? 'Preview' : 'Aperçu');
    await expect(host.getByTestId('publication-version')).toContainText(language === 'en' ? 'draft' : 'brouillon');

    const copyName = language === 'en' ? 'Copy URL' : 'Copier l’URL';
    const copy = host.getByRole('button', { name: copyName, exact: true }).first();

    const qr = host
      .getByRole('button', { name: language === 'en' ? 'Show QR code' : 'Afficher le code QR', exact: true })
      .first();

    const sizes = { copy: await copy.boundingBox(), qr: await qr.boundingBox() };
    await copy.click();
    await expect.poll(() => page.evaluate(() => (window as any).__clipboardWrites.length)).toBe(1);

    const message =
      language === 'en'
        ? 'Could not copy the URL. Copy it manually from the field below.'
        : 'Impossible de copier l’URL. Copiez-la manuellement depuis le champ ci-dessous.';
    await expect.soft(host.getByRole('status').filter({ hasText: message })).toBeVisible({ timeout: 2000 });

    const manual = host.getByRole('textbox', { name: copyName, exact: true });
    await expect.soft(manual).toBeVisible({ timeout: 1000 });

    let selection = null;

    if (await manual.count()) {
      await manual.click();
      await expect(manual).toHaveValue(deployment.url);
      selection = await manual.evaluate((n: HTMLInputElement) => ({
        start: n.selectionStart,
        end: n.selectionEnd,
        length: n.value.length,
      }));
      expect(selection.start).toBe(0);
      expect(selection.end).toBe(deployment.url.length);
    }

    await page.screenshot({ path: info.outputPath('clipboard-refused.png') });
    await info.attach('clipboard-behavior.json', {
      body: JSON.stringify({
        language,
        sizes,
        manualCount: await manual.count(),
        selection,
        status: await host.getByRole('status').allTextContents(),
      }),
      contentType: 'application/json',
    });

    for (const box of Object.values(sizes)) {
      expect.soft(box!.width).toBeGreaterThanOrEqual(44);
      expect.soft(box!.height).toBeGreaterThanOrEqual(44);
    }
    await copy.click();
    await expect(
      host.getByRole('button', { name: language === 'en' ? 'URL copied' : 'URL copiée', exact: true }),
    ).toBeVisible();
    expect(await page.evaluate(() => (window as any).__clipboardWrites)).toEqual([deployment.url, deployment.url]);
    await expect(manual).toHaveCount(0);

    // Both IDE startup requests were intercepted locally, alongside any unexpected mutation.
    expect(
      blockedMutations.filter((value) => value !== 'POST /api/runtime/runtime/boot' && !value.endsWith('/ide-state')),
    ).toEqual([]);
  });
}

for (const [language, width, status, id] of [
  ['en', 1440, 'READY', 'current'],
  ['fr', 390, 'READY', 'current'],
  ['en', 768, 'BUILDING', 'current'],
  ['fr', 1440, 'READY', undefined],
] as const) {
  test.describe(`receipt ${language} ${width} ${status}`, () => {
    test.use({ hasTouch: width < 1000, viewport: { width, height: 900 } });
    test('only the acknowledged publication can be shared', async ({ page, baseURL }) => {
      const receipt = { posts: 0, status, id, refreshed: false };
      const { projectId, email } = await fixture(page, baseURL!, true, receipt);
      await page.context().addCookies([{ name: 'vibecore-lang', value: language, url: baseURL! }]);
      await page.addInitScript(() => {
        Object.defineProperty(navigator, 'clipboard', {
          value: {
            writeText: async (text: string) => {
              document.body.dataset.copied = text;
            },
          },
        });
      });
      await page.goto(`/projects/${projectId}/ide?panel=deployments`, { waitUntil: 'domcontentloaded' });

      const panel = page.getByTestId('publication');
      const link = panel.locator('a.bolt-publication-voir');
      await expect(
        page.locator('.bolt-user-message-bubble').filter({ hasText: 'Synthetic Publish layout shell ready' }).first(),
      ).toBeAttached();
      await expect(link).toHaveAttribute('href', deployment.url);
      expect(receipt.posts).toBe(0);

      const publish = panel.getByTestId('publication-republier');

      if (width < 1000) {
        await publish.tap();
      } else {
        await publish.press('Enter');
      }

      await expect.poll(() => receipt.refreshed).toBe(true);
      expect(receipt.posts).toBe(1);

      const copy = panel
        .getByRole('button', { name: language === 'fr' ? 'Copier l’URL' : 'Copy URL', exact: true })
        .first();

      if (id && status === 'READY') {
        await expect.soft(link).toHaveAttribute('href', 'https://new.example.test');

        if (width < 1000) {
          await copy.tap();
        } else {
          await copy.press('Space');
        }

        await expect(page.locator('body')).toHaveAttribute('data-copied', 'https://new.example.test');
        await expect(panel.getByTestId('publication-pastille')).toHaveText('Production');
      } else {
        await expect(link).toHaveCount(0);
        await expect(copy).toBeDisabled();
        await expect(page.locator('body')).not.toHaveAttribute('data-copied', /.+/);
      }

      const reopen = page.url();
      receipt.refreshed = false;

      if (language === 'fr') {
        await page.context().clearCookies();

        const login = await page.request.post(`${api}/auth/login`, { data: { email, password: 'Password123!' } });
        expect(login.ok()).toBe(true);
        await page.context().addCookies([
          { name: 'vc_session', value: (await login.json()).token, url: baseURL!, httpOnly: true, sameSite: 'Lax' },
          { name: 'vibecore-lang', value: language, url: baseURL! },
        ]);
        await page.goto('about:blank');
        await page.goto(reopen, { waitUntil: 'domcontentloaded' });
      } else {
        await page.reload({ waitUntil: 'domcontentloaded' });
      }

      await expect.poll(() => receipt.refreshed).toBe(true);
      await expect(
        page.locator('.bolt-user-message-bubble').filter({ hasText: 'Synthetic Publish layout shell ready' }).first(),
      ).toBeAttached();

      if (id && status === 'READY') {
        await expect(link).toHaveAttribute('href', 'https://new.example.test');

        if (width < 1000) {
          await copy.tap();
        } else {
          await copy.press('Space');
        }

        await expect(page.locator('body')).toHaveAttribute('data-copied', 'https://new.example.test');
      } else {
        await expect(copy).toBeDisabled();
        await expect(link).toHaveCount(0);
      }

      expect(new URL(reopen).searchParams.get('publication')).toBe(id ?? '');
      expect(receipt.posts).toBe(1);
    });
  });
}

test('a publication from another project cannot select this project’s previous link', async ({ page, baseURL }) => {
  const prior = { posts: 0, status: 'READY', refreshed: false, includeB: true };
  const origin = await fixture(page, baseURL!, true, prior);
  const panel = page.getByTestId('publication');
  const link = panel.locator('a.bolt-publication-voir');
  const search = '?panel=deployments&publication=current';
  await page.goto(`/projects/${origin.projectId}/ide${search}`, { waitUntil: 'domcontentloaded' });
  await expect(link).toHaveAttribute('href', 'https://new.example.test');
  expect(prior.posts).toBe(0);
  await page.goto('about:blank');
  await page.context().clearCookies();

  const other = { posts: 0, status: 'READY', refreshed: false };
  const { projectId } = await fixture(page, baseURL!, true, other);
  expect(projectId).not.toBe(origin.projectId);
  await page.goto(`/projects/${projectId}/ide${search}`, {
    waitUntil: 'domcontentloaded',
  });

  const choice = panel.getByRole('combobox', { name: 'Choose a version' });
  await expect(
    page.locator('.bolt-user-message-bubble').filter({ hasText: 'Synthetic Publish layout shell ready' }).first(),
  ).toBeAttached();
  await expect(choice).toBeVisible();
  await expect(link).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'Copy URL', exact: true })).toBeDisabled();
  await choice.press('ArrowDown');
  await expect(link).toHaveAttribute('href', deployment.url);
  await expect(page).toHaveURL(/publication=synthetic-ready/);
  expect(other.posts).toBe(0);
});
