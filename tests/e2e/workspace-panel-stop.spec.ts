import { expect, test } from '@playwright/test';

for (const language of ['en', 'fr']) {
  test(`runtime panel keeps a confirmed stop quiet until restart (${language})`, async ({ page, baseURL }) => {
    const api = process.env.SAAS_API_URL ?? 'http://127.0.0.1:3001';

    const registration = await page.request.post(`${api}/auth/register`, {
      data: {
        email: `quiet-${crypto.randomUUID()}@local.test`,
        password: 'Password123!',
        name: 'Stop test',
        organizationName: 'Stop test',
      },
    });
    expect(registration.status()).toBe(201);

    const auth = await registration.json();

    const creation = await page.request.post(`${api}/orgs/${auth.organization.id}/projects`, {
      headers: { authorization: `Bearer ${auth.token}` },
      data: { name: 'Synthetic stopped workspace' },
    });
    expect(creation.ok()).toBe(true);

    const projectId = (await creation.json()).project.id;

    /*
     * Match the terminal action's target even when the IDE session has already started.
     * A receipt for a different workspace is deliberately ignored by the workbench.
     */
    const dashboard = await page.request.get(`${api}/projects/${projectId}/dashboard`, {
      headers: { authorization: `Bearer ${auth.token}` },
    });
    expect(dashboard.ok()).toBe(true);

    const workspaceId = (await dashboard.json()).workspace?.id ?? projectId;
    await page.context().addCookies([
      { name: 'vc_session', value: auth.token, url: baseURL!, httpOnly: true, sameSite: 'Lax' },
      { name: 'vibecore-lang', value: language, url: baseURL! },
    ]);

    // The terminal transport is captive. A GET here fans out to files, processes and ports.
    const calls: string[] = [];

    await page.route('**/api/runtime/runtime/boot', (route) => route.fulfill({ status: 503, json: { ok: false } }));
    await page.route('**/api/models**', (route) => route.fulfill({ json: [] }));
    await page.route('**/api/models/**', (route) => route.fulfill({ json: [] }));

    let rejectStop = true;
    await page.route(`**/projects/${projectId}/ide-panel/terminal`, async (route) => {
      const request = route.request();

      if (request.method() === 'POST') {
        const form = await new Response(request.postDataBuffer(), { headers: request.headers() }).formData();
        expect(form.get('workspaceId')).toBe(workspaceId);
        expect(['stop-workspace', 'restart-workspace']).toContain(form.get('intent'));

        const stopped = form.get('intent') === 'stop-workspace';
        calls.push(stopped ? 'stop' : 'restart');

        if (stopped && rejectStop) {
          rejectStop = false;
          return route.fulfill({ status: 409, json: { ok: false } });
        }

        return route.fulfill({ json: { ok: true, workspaceId } });
      }

      calls.push('read');

      return route.fulfill({
        json: {
          data: {
            workspaceId,
            runtimeStatus: { id: workspaceId, status: 'running' },
            runtimePorts: [{ port: 4321, ready: true }],
          },
        },
      });
    });

    /*
     * Runtime panels are a desktop tool. Reload the stopped project at the
     * device width before returning to the desktop controls.
     */
    const device = page.viewportSize()!;
    const desktop = { width: 1440, height: 900 };
    await page.setViewportSize(desktop);

    // Initial IDE hydration replaces the default Shell pane with the persisted layout.
    const layout = page.waitForResponse(
      (response) => response.url().endsWith('/ide-state') && response.request().method() === 'PUT',
    );
    await page.goto(`/projects/${projectId}/ide?panel=terminal&lang=${language}`);

    expect((await layout).ok()).toBe(true);
    await expect(page.locator('[data-terminal-control="sessions-trigger"]').first()).toBeVisible();

    const toggle = page.locator('.bolt-project-terminal-direct-tools button');
    const panel = page.getByTestId('terminal-hub-panel');
    const action = (intent: string) => panel.locator(`form:has(input[value="${intent}"]) button`);
    await toggle.click();
    await expect(panel).toContainText(':4321');
    await action('stop-workspace').click();
    await expect(panel.locator('.terminal-error')).toBeVisible();
    await expect(action('stop-workspace')).toBeEnabled();
    await expect(panel).toContainText(':4321');
    calls.length = 0;
    await action('stop-workspace').click();
    await expect(action('restart-workspace')).toBeEnabled();
    expect(calls).toEqual(['stop']);
    await expect(panel).not.toContainText(':4321');
    await toggle.click();
    await toggle.click();
    await expect(action('stop-workspace')).toBeDisabled();
    await expect(panel).toContainText(language === 'fr' ? 'arrêté' : 'Stopped');
    await action('restart-workspace').click();
    await expect(panel).toContainText(':4321');
    expect(calls).toEqual(['stop', 'restart', 'read']);
    await action('stop-workspace').click();
    await expect(action('stop-workspace')).toBeDisabled();

    const boots: string[] = [];
    page.on('request', (request) => {
      if (request.url().endsWith('/runtime/boot')) {
        boots.push(request.method());
      }
    });
    await page.setViewportSize(device);
    await page.reload();
    await expect(page.locator('[data-terminal-control="sessions-trigger"]').first()).toBeVisible();
    await page.setViewportSize(desktop);
    await toggle.click();
    await expect(action('stop-workspace')).toBeDisabled();
    await expect(action('restart-workspace')).toBeEnabled();
    expect(calls).toEqual(['stop', 'restart', 'read', 'stop']);
    expect(boots).toEqual([]);
  });
}
