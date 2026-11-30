import { expect, test } from '@playwright/test';

test('each project restores only its own unsent draft beside a standalone draft', async ({
  page,
  request,
  baseURL,
}) => {
  test.setTimeout(90000);

  const api = process.env.SAAS_API_URL ?? 'http://127.0.0.1:3001';

  const registration = await request.post(api + '/auth/register', {
    data: {
      email: crypto.randomUUID() + '@local.test',
      password: 'Password123!',
      name: 'Draft scope',
    },
  });
  expect(registration.ok()).toBe(true);

  const { token, organization } = await registration.json();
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
      .poll(() => page.evaluate((id) => sessionStorage.getItem('ecode:composer-draft:' + id), project.id))
      .toBe(draft);
  }

  for (const project of [a, b]) {
    await open(project);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('log').getByText(project.name, { exact: true })).toBeVisible();
    await expect(composer).toHaveValue('Draft for ' + project.name);
  }

  const cookies = await page.context().cookies();
  expect(decodeURIComponent(cookies.find((cookie) => cookie.name === 'cachedPrompt')!.value)).toBe(standalone);
  expect(sends).toBe(0);
});
