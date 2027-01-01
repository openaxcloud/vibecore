import { expect, test } from '@playwright/test';

test('each project restores only its own unsent draft beside a standalone draft', async ({
  page,
  request,
  baseURL,
}) => {
  test.setTimeout(150000);

  const api = process.env.SAAS_API_URL ?? 'http://127.0.0.1:3001';

  const email = crypto.randomUUID() + '@local.test';
  const password = crypto.randomUUID();
  const registration = await request.post(api + '/auth/register', {
    data: {
      email,
      password,
      name: 'Draft scope',
    },
  });
  expect(registration.ok()).toBe(true);

  const { token, organization, user } = await registration.json();
  const headers = { authorization: 'Bearer ' + token };
  const standalone = 'Standalone draft';
  await page.context().addCookies([
    { name: 'vc_session', value: token, url: baseURL!, httpOnly: true },
    { name: 'cachedPrompt', value: encodeURIComponent(standalone), url: baseURL! },
  ]);

  let sends = 0;
  await page.route('**/api/chat', (route) => {
    sends++;
    return route.abort();
  });

  const create = async (name: string) => {
    const created = await request.post(`${api}/orgs/${organization.id}/projects`, { headers, data: { name } });
    expect(created.ok()).toBe(true);

    const { project } = await created.json();

    const seeded = await request.put(`${api}/projects/${project.id}/ide-state`, {
      headers,
      data: { state: { chat: { messages: [{ id: 'welcome', role: 'assistant', content: name }] } } },
    });
    expect(seeded.ok()).toBe(true);

    return { id: project.id as string, name };
  };

  const a = await create('Project Atlas');
  const b = await create('Project Boreal');

  const open = async (project: typeof a) => {
    await page.goto(`/projects/${project.id}/ide`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('log').getByText(project.name, { exact: true })).toBeVisible({ timeout: 30000 });
  };

  const composer = page.locator('.bolt-project-chatbox textarea');

  for (const project of [a, b]) {
    await open(project);
    await expect(composer).toHaveValue('');

    const draft = 'Draft for ' + project.name;
    await composer.fill(draft);
    await expect
      .poll(() =>
        page.evaluate(
          (scope) => sessionStorage.getItem('ecode:composer-draft:' + JSON.stringify(scope)),
          [project.id, user.id, null],
        ),
      )
      .toBe(draft);
  }

  for (const project of [a, b]) {
    await open(project);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('log').getByText(project.name, { exact: true })).toBeVisible();
    await expect(composer).toHaveValue('Draft for ' + project.name);
  }

  // Sign out other devices using a separate, authenticated session.
  const second = await request.post(api + '/auth/login', { data: { email, password } });
  expect(second.ok()).toBe(true);

  const revoke = await request.post(api + '/auth/logout-all', {
    headers: { authorization: 'Bearer ' + (await second.json()).token },
  });
  expect(revoke.ok()).toBe(true);
  expect((await revoke.json()).revoked).toBeGreaterThan(0);

  await composer.fill('Last edit before sign-in');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForURL('**/login?**');
  expect(new URL(page.url()).searchParams.get('returnTo')?.split('?')[0]).toBe(`/projects/${b.id}/ide`);
  await page.locator('input[name=email]').fill(email);
  await page.locator('input[name=password]').fill(password);
  await page.locator('input[name=password]').press('Enter');
  await expect(page.getByRole('log').getByText(b.name, { exact: true })).toBeVisible({ timeout: 30000 });
  await expect(composer).toHaveValue('Last edit before sign-in');

  const cookies = await page.context().cookies();
  expect(decodeURIComponent(cookies.find((cookie) => cookie.name === 'cachedPrompt')!.value)).toBe(standalone);
  expect(sends).toBe(0);
});
