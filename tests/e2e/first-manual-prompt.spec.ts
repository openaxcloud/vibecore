import { expect, test, type Page, type Route } from '@playwright/test';

async function createProject(page: Page, baseURL: string, language: string) {
  const api = process.env.SAAS_API_URL ?? 'http://127.0.0.1:3001';

  const registration = await page.request.post(`${api}/auth/register`, {
    data: { email: `prompt-${crypto.randomUUID()}@local.test`, password: 'Synthetic123!', name: 'Prompt QA' },
  });
  expect(registration.ok()).toBe(true);

  const { token, organization } = await registration.json();

  const creation = await page.request.post(`${api}/orgs/${organization.id}/projects`, {
    headers: { authorization: `Bearer ${token}` },
    data: { name: 'First idea' },
  });
  expect(creation.ok()).toBe(true);

  const { project } = await creation.json();
  await page.context().addCookies([
    { name: 'vc_session', value: token, url: baseURL, httpOnly: true },
    { name: 'vibecore-lang', value: language, url: baseURL },
  ]);
  await page.route('**/api/models*', (route) => route.fulfill({ json: { modelList: [] } }));

  return project;
}

async function openProject(page: Page, projectId: string) {
  // Test submission in the loaded composer, independently of the initial shell replacement.
  const conversation = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      url.pathname === `/api/projects/${projectId}/ai/conversations` &&
      url.searchParams.get('limit') === '1' &&
      response.ok()
    );
  });
  await page.goto(`/projects/${projectId}/ide`, { waitUntil: 'domcontentloaded' });
  await conversation;
}

function reply(route: Route) {
  return route.fulfill({
    headers: { 'content-type': 'text/plain', 'x-vercel-ai-data-stream': 'v1' },
    body: '0:"Local assistant reply"\nd:{"finishReason":"stop"}\n',
  });
}

for (const width of [390, 1440]) {
  for (const language of ['en', 'fr']) {
    test(`Run shortcut guidance from the Agent draft — ${width}px ${language}`, async ({ page, baseURL }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });

      const project = await createProject(page, baseURL!, language);
      await openProject(page, project.id);

      if (width === 390) {
        await page.getByTestId('mobile-bottom-navigation').getByTestId('tab-agent').press('Enter');
      }

      const french = language === 'fr';

      const composer = page
        .getByRole('textbox', { name: french ? 'Prompt de l’agent' : 'Agent prompt', exact: true })
        .filter({ visible: true })
        .first();

      const label = french ? 'Exécuter l’application' : 'Run app';
      const hint = page.locator('small').filter({ hasText: label });
      await composer.fill('Menu local');

      if (width === 390) {
        await expect(hint).toHaveCount(0);
        return;
      }

      await expect(hint).toBeInViewport();
      await expect(composer).toHaveAccessibleDescription(await hint.innerText());
      await expect(hint).toContainText(french ? 'Entrée' : 'Enter');

      let sends = 0;
      await page.route('**/api/chat', (route) => {
        sends++;

        return route.abort();
      });
      await composer.press('Control+Enter');
      await expect(
        page
          .getByRole('button', { name: french ? 'Afficher les journaux' : 'View logs', exact: true })
          .filter({ visible: true })
          .first(),
      ).toBeVisible();
      await expect(composer).toHaveValue('Menu local');
      expect(sends).toBe(0);
    });

    test(`first prompt example — ${width}px ${language}`, async ({ page, baseURL }) => {
      const french = language === 'fr';
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });

      const project = await createProject(page, baseURL!, language);
      await page.route('**/api/chat', reply);
      await openProject(page, project.id);

      if (width === 390) {
        await page.getByTestId('mobile-bottom-navigation').getByTestId('tab-agent').click();
      }

      const composer = page
        .getByRole('textbox', { name: french ? 'Prompt de l’agent' : 'Agent prompt', exact: true })
        .filter({ visible: true })
        .first();
      await expect(composer).toBeEditable();
      await composer.click();
      await expect(composer).toBeFocused();
      await page.screenshot({ path: test.info().outputPath('empty-project.png') });
      await expect(composer).toHaveAttribute(
        'placeholder',
        french ? 'Crée un menu pour mon café' : 'Create a café menu',
      );
      expect(
        await composer.evaluate(
          (el) =>
            el.matches(':placeholder-shown') &&
            el.scrollWidth <= el.clientWidth + 1 &&
            el.scrollHeight <= el.clientHeight + 1,
        ),
      ).toBe(true);
      await composer.fill('A local synthetic idea');
      await page.locator('.bolt-composer-send-button:visible').first().click();
      await expect(composer).toHaveAttribute(
        'placeholder',
        french ? 'Construire, corriger, refactoriser…' : 'Build, fix or refactor — describe it…',
      );
    });

    test(`first typed project prompt reports a service refusal — ${width}px ${language}`, async ({ page, baseURL }) => {
      const mobile = width === 390;
      const french = language === 'fr';
      await page.setViewportSize({ width, height: mobile ? 844 : 900 });

      const project = await createProject(page, baseURL!, language);

      const attempts: { conversationId: string; messages: { id: string; role: string; content: string }[] }[] = [];

      let refuse!: () => void;

      const pending = new Promise<void>((resolve) => {
        refuse = resolve;
      });
      await page.route('**/api/chat', async (route) => {
        attempts.push(route.request().postDataJSON());

        if (attempts.length > 1) {
          await reply(route);
          return;
        }

        await pending;
        await route.fulfill({
          status: 503,
          json: { message: 'Service unavailable', statusCode: 503, isRetryable: true },
        });
      });
      await openProject(page, project.id);

      if (mobile) {
        await page.getByTestId('mobile-bottom-navigation').getByTestId('tab-agent').click();
      }

      const composer = page
        .getByRole('textbox', { name: french ? 'Prompt de l’agent' : 'Agent prompt', exact: true })
        .filter({ visible: true })
        .first();

      const idea = french ? 'Je veux une liste de courses.' : 'I want a shopping list.';
      await composer.click();

      if (mobile) {
        await page.setViewportSize({ width, height: 550 });
      }

      try {
        await page.keyboard.type(idea);
        await expect(composer).toHaveValue(idea);

        const send = page.locator('.bolt-composer-send-button:visible').first();
        await expect(send).toBeEnabled();

        if (mobile) {
          await composer.press('Enter');
        } else {
          await send.click();
        }

        await expect(
          page.locator('.bolt-chat-message-row-user:visible').getByText(idea, { exact: true }),
        ).toBeVisible();
        await expect(
          page
            .getByRole('button', { name: french ? 'Arrêter la génération' : 'Stop generation', exact: true })
            .filter({ visible: true })
            .first(),
        ).toBeVisible();
      } finally {
        refuse();
      }

      const alert = page
        .getByRole('alert')
        .filter({ has: page.getByRole('button', { name: french ? 'Réessayer' : 'Try again' }) })
        .filter({ visible: true })
        .first();
      await expect(alert).toBeVisible();
      expect(attempts).toHaveLength(1);
      await expect(alert.locator('textarea')).toHaveValue(idea);
      await alert.getByRole('button', { name: french ? 'Réessayer' : 'Try again' }).click();
      await expect(
        page.getByText('Local assistant reply', { exact: true }).filter({ visible: true }).first(),
      ).toBeVisible();
      expect(attempts).toHaveLength(2);
      expect(attempts[1].conversationId).toBeTruthy();
      expect(attempts[1].conversationId).toBe(attempts[0].conversationId);

      const users = attempts.map((attempt) => attempt.messages.filter((message) => message.role === 'user'));
      expect(users[0]).toHaveLength(1);
      expect(users[1]).toEqual(users[0]);
    });
  }
}

for (const action of ['Enter', 'click', 'disconnect'] as const) {
  test(`first desktop prompt ignores composition Enter then handles ${action}`, async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 1440, height: 900 });

    const project = await createProject(page, baseURL!, 'en');

    let posts = 0;
    let accepted: { conversationId: string; messages: { id: string; role: string; content: string }[] };
    await page.route('**/api/chat', async (route) => {
      posts++;

      if (action === 'disconnect') {
        accepted = route.request().postDataJSON();
        await route.abort('connectionreset');
      } else {
        await reply(route);
      }
    });
    await openProject(page, project.id);

    const composer = page.getByRole('textbox', { name: 'Agent prompt', exact: true }).filter({ visible: true }).first();
    const idea = 'Make a reading list';
    await composer.click();
    await page.keyboard.type(idea);

    const send = page.getByRole('button', { name: 'Send message', exact: true }).filter({ visible: true }).first();
    await expect(send).toBeEnabled();
    await composer.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', isComposing: true });
    await expect(composer).toHaveValue(idea);
    expect(posts).toBe(0);

    if (action === 'Enter') {
      await composer.press('Enter');
    } else {
      await send.click();
    }

    const userRow = page.locator('.bolt-chat-message-row-user:visible').getByText(idea, { exact: true });

    if (action === 'disconnect') {
      const alert = page
        .getByRole('alert')
        .filter({ hasText: 'The AI may still be working' })
        .filter({ visible: true })
        .first();
      await expect(alert).toBeVisible();
      await expect(alert.locator('textarea')).toHaveValue(idea);
      await expect(alert.getByRole('button', { name: 'Try again' })).toHaveCount(0);

      // The local transport lost its reply; the same conversation already has the accepted turn.
      const user = accepted!.messages.filter((message) => message.role === 'user');
      expect(user).toHaveLength(1);

      const stored = await page.request.put(
        `/api/projects/${project.id}/ai/conversations/${accepted!.conversationId}/transcript`,
        {
          data: {
            messages: [
              { clientId: user[0].id, role: 'user', content: user[0].content },
              { clientId: 'local-accepted-reply', role: 'assistant', content: 'Already accepted reply' },
            ],
          },
        },
      );
      expect(stored.ok()).toBe(true);
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      await expect(
        page.getByText('Already accepted reply', { exact: true }).filter({ visible: true }).first(),
      ).toBeVisible();
      await expect(alert).toBeHidden();
    } else {
      await expect(
        page.getByText('Local assistant reply', { exact: true }).filter({ visible: true }).first(),
      ).toBeVisible();
    }

    await expect(userRow).toHaveCount(1);
    expect(posts).toBe(1);
  });
}

for (const [width, language] of [
  [390, 'fr'],
  [820, 'en'],
] as const) {
  test(`Agent start card opens project panels without sending a prompt — ${width}px ${language}`, async ({
    page,
    baseURL,
  }) => {
    await page.setViewportSize({ width, height: 844 });

    const project = await createProject(page, baseURL!, language);

    let requests = 0;
    await page.route('**/api/chat', (route) => {
      requests++;
      return reply(route);
    });
    await openProject(page, project.id);

    const dock = page.getByTestId('mobile-bottom-navigation');
    await dock.getByTestId('tab-agent').click();

    const card = page.locator('.bolt-mobile-agent-start-card');
    await expect(card).toBeVisible();
    expect
      .soft(await card.innerText())
      .not.toMatch(/Aperçu disponible|Preview available|Context loaded|Contexte chargé/);

    const fr = language === 'fr';
    const run = dock.getByTestId('button-play-stop');
    const icon = run.locator('span').first();
    expect.soft(await icon.evaluate((el) => getComputedStyle(el).maskImage)).not.toBe('none');
    await expect.soft(icon).toHaveCSS('opacity', '1', { timeout: 2000 });

    const suggestions = page.locator('.bolt-mobile-agent-start-actions button > span[aria-hidden]');
    expect
      .soft(
        await suggestions.evaluateAll((icons) =>
          icons.every((item) => {
            const style = getComputedStyle(item);
            return style.backgroundColor === style.color;
          }),
        ),
      )
      .toBe(true);
    await expect
      .soft(
        page.getByRole('button', {
          name: fr ? 'Demander à l’agent de lancer l’aperçu' : 'Ask the agent to start the preview',
        }),
      )
      .toBeVisible({ timeout: 2000 });

    for (const [name, panel] of [
      [fr ? 'Aperçu' : 'Preview', 'preview'],
      [fr ? 'Publier' : 'Publish', 'deployments'],
      [fr ? 'Fichiers' : 'Files', 'files'],
    ]) {
      const action = card.getByRole('button', { name, exact: true });
      await expect(action).toBeInViewport({ timeout: 3000 });
      expect((await action.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await action.click();
      await expect(page).toHaveURL(new RegExp('[?&]panel=' + panel + '(&|$)'));
      await expect(page.locator('.bolt-responsive-ide-mobile')).toHaveAttribute(
        'data-mobile-panel',
        panel === 'deployments' ? 'deploy' : panel,
      );
      await dock.getByTestId('tab-agent').click();
    }
    expect(requests).toBe(0);
  });
}

for (const turnIndex of [null, 0, 1] as const) {
  test(`chat rollback requires an associated snapshot (turnIndex=${turnIndex})`, async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 1512, height: 771 });

    const project = await createProject(page, baseURL!, 'en');
    const session = (await page.context().cookies()).find((cookie) => cookie.name === 'vc_session');
    const headers = { authorization: `Bearer ${session!.value}` };
    const base = `${process.env.SAAS_API_URL ?? 'http://127.0.0.1:3001'}/projects/${project.id}`;
    const created = await page.request.post(`${base}/ai/conversations`, { headers, data: { title: 'Workshop' } });
    expect(created.ok()).toBe(true);

    const { conversation } = await created.json();

    const messages = [
      { clientId: 'one', role: 'user', content: 'Build a workshop page' },
      { clientId: 'two', role: 'assistant', content: 'What are your hours?' },
      { clientId: 'three', role: 'user', content: 'Show Saturday hours' },
      { clientId: 'four', role: 'assistant', content: 'Saturday morning' },
    ];

    expect(
      (
        await page.request.put(`${base}/ai/conversations/${conversation.id}/transcript`, {
          headers,
          data: { messages },
        })
      ).ok(),
    ).toBe(true);
    expect(
      (
        await page.request.put(`${base}/ide-state`, {
          headers,
          data: { state: { chat: { metadata: { aiConversationId: conversation.id } } } },
        })
      ).ok(),
    ).toBe(true);

    const snapshots = [
      {
        id: 'test-snapshot',
        kind: turnIndex !== null ? 'before-ai-change' : 'manual',
        createdAt: new Date().toISOString(),
        ...(turnIndex !== null ? { conversationId: conversation.id, turnIndex } : {}),
      },
    ];

    await page.route('**/api/chat', (route) => route.abort());
    await page.route('**/ide-panel/snapshots', (route) => route.fulfill({ json: { data: { snapshots } } }));

    const loaded = page.waitForResponse((response) => response.url().endsWith('/ide-panel/snapshots'));
    await openProject(page, project.id);
    await loaded;
    await expect(page.getByText('What are your hours?', { exact: true }).first()).toBeVisible();
    await page.getByRole('button', { name: 'Conversation history', exact: true }).click();

    const rollback = page.getByRole('button', { name: /Rollback to checkpoint Build a workshop page/i }).first();
    await expect(rollback).toBeVisible();
    await expect(rollback).toBeEnabled({ enabled: turnIndex === 0 });

    const later = page.getByRole('button', { name: /Rollback to checkpoint Show Saturday hours/i }).first();
    await expect(later).toBeVisible();
    await expect(later).toBeEnabled({ enabled: turnIndex === 1 });
  });
}

for (const [width, language] of [
  [390, 'fr'],
  [768, 'en'],
  [1440, 'fr'],
] as const) {
  test(`project suggestions prepare an editable draft without sending — ${width}px ${language}`, async ({
    page,
    baseURL,
  }) => {
    await page.setViewportSize({ width, height: 900 });

    const project = await createProject(page, baseURL!, language);

    let requests = 0;
    await page.route('**/api/chat', (route) => {
      requests++;
      return reply(route);
    });
    await page.route('**/api/runtime/**', (route) => route.fulfill({ status: 503, json: { error: 'Unavailable' } }));
    await openProject(page, project.id);

    const mobile = width < 1000;

    if (mobile) {
      await page.getByTestId('mobile-bottom-navigation').getByTestId('tab-agent').click();
    } else {
      const summary = page.locator('.vc-agent-next summary:visible');
      await summary.focus();
      await summary.press('Enter');
    }

    const choice = page
      .locator(mobile ? '.bolt-mobile-agent-start-actions button:visible' : '.vc-agent-next details button:visible')
      .first();
    await choice.click();

    const composer = page.locator('.bolt-project-chatbox textarea:visible').first();
    await expect(composer).toBeFocused();
    await expect(composer).not.toHaveValue('');
    await composer.press('End');
    await composer.press('!');
    await expect(composer).toHaveValue(/!/);
    expect(requests).toBe(0);
  });
}
