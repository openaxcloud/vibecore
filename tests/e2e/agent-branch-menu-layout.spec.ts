import { expect, test } from '@playwright/test';

test('the agent header menu keeps its actions inside the viewport', async ({ page, request, baseURL }, testInfo) => {
  test.setTimeout(90000);

  const api = process.env.SAAS_API_URL ?? 'http://127.0.0.1:3001';

  const auth = await request.post(api + '/auth/register', {
    data: { email: crypto.randomUUID() + '@local.test', name: 'Agent layout', password: 'Password123!' },
  });
  expect(auth.ok()).toBe(true);

  const { organization, token } = await auth.json();
  const headers = { authorization: 'Bearer ' + token };

  const created = await request.post(api + '/orgs/' + organization.id + '/projects', {
    headers,
    data: { name: 'Layout check' },
  });
  expect(created.ok()).toBe(true);

  const { project } = await created.json();
  const branch = 'Notes from the previous conversation';

  const state = await request.put(api + '/projects/' + project.id + '/ide-state', {
    headers,
    data: {
      state: {
        chat: {
          messages: [{ id: 'welcome', role: 'assistant', content: 'Synthetic notes' }],
          conversations: [
            {
              id: 'notes',
              title: branch,
              messages: [],
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
          ],
        },
      },
    },
  });
  expect(state.ok()).toBe(true);
  await page.context().addCookies([{ name: 'vc_session', value: token, url: baseURL!, httpOnly: true }]);
  await page.goto('/projects/' + project.id + '/ide', { waitUntil: 'domcontentloaded' });

  const compact = page.viewportSize()!.width < 1200;
  const trigger = compact ? page.getByTestId('mobile-agent-menu-trigger') : page.locator('.bolt-branches-menu-trigger');
  await trigger.click({ timeout: 45000 });

  const menu = compact ? page.getByTestId('mobile-agent-menu-sheet') : page.locator('.bolt-branches-menu-popover');

  const action = compact
    ? menu.getByTestId('mobile-agent-menu-close')
    : menu.getByRole('button', { name: branch + ' 0', exact: true });
  await expect(action).toBeVisible();

  const box = await menu.boundingBox();
  const capture = testInfo.outputPath('agent-branches.png');
  await page.screenshot({ path: capture, animations: 'disabled' });
  await testInfo.attach('agent-branches', { path: capture, contentType: 'image/png' });
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  await action.click({ trial: true, timeout: 3000 });

  if (compact) {
    await action.click();
  } else {
    await page.keyboard.press('Tab');
    await page.keyboard.press('Escape');
  }

  await expect(menu).toBeHidden();

  if (!compact) {
    await expect(trigger).toBeFocused();
  }
});
