import { expect, test } from '@playwright/test';

test('the completed turn reaches its server transcript while the IDE-state acknowledgement is pending', async ({
  page,
  request,
  baseURL,
}) => {
  const api = process.env.SAAS_API_URL ?? 'http://127.0.0.1:3001';

  const registration = await request.post(api + '/auth/register', {
    data: { email: crypto.randomUUID() + '@local.test', password: 'Password123!', name: 'Completed turn' },
  });
  expect(registration.ok()).toBe(true);

  const { token, organization } = await registration.json();
  const headers = { authorization: 'Bearer ' + token };

  const created = await request.post(api + '/orgs/' + organization.id + '/projects', {
    headers,
    data: { name: 'Atlas' },
  });
  expect(created.ok()).toBe(true);

  const projectId = (await created.json()).project.id;
  const projectUrl = api + '/projects/' + projectId;
  const createdChat = await request.post(projectUrl + '/ai/conversations', { headers, data: { title: 'Atlas' } });
  expect(createdChat.ok()).toBe(true);

  const conversation = (await createdChat.json()).conversation.id;
  const greeting = 'Bienvenue dans Atlas';

  const seeded = await request.put(projectUrl + '/ide-state', {
    headers,
    data: {
      state: {
        chat: {
          metadata: { aiConversationId: conversation },
          messages: [{ id: 'welcome', role: 'assistant', content: greeting }],
        },
      },
    },
  });
  expect(seeded.ok()).toBe(true);
  await page.context().addCookies([
    { name: 'vc_session', value: token, url: baseURL!, httpOnly: true },
    { name: 'vibecore-lang', value: 'fr', url: baseURL! },
  ]);

  let release!: () => void;

  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/ide-state', async (route) => {
    if (route.request().method() !== 'PUT') {
      return route.continue();
    }

    const response = await route.fetch();
    await gate;

    return route.fulfill({ response });
  });

  const answer = 'Compte rendu terminé pour Atlas.';
  const prompt = 'Rédige une note pour Atlas';

  let sends = 0;
  await page.route('**/api/chat', async (route) => {
    sends++;

    const frames = [
      ['f', { messageId: crypto.randomUUID() }],
      ['0', answer],
      [
        '8',
        [
          {
            type: 'streamTerminal',
            status: 'complete',
            reason: 'finished',
            finishReason: 'stop',
            segments: 1,
            fileActions: 0,
            openActions: 0,
            openArtifacts: 0,
          },
        ],
      ],
      ['d', { finishReason: 'stop', usage: { promptTokens: 0, completionTokens: 0 } }],
    ];
    await route.fulfill({
      headers: { 'x-vercel-ai-data-stream': 'v1', 'content-type': 'text/plain' },
      body: frames.map(([key, value]) => key + ':' + JSON.stringify(value) + '\n').join(''),
    });
  });

  try {
    const pendingWrite = page.waitForRequest((r) => r.method() === 'PUT' && r.url().endsWith('/ide-state'));
    await page.goto('/projects/' + projectId + '/ide', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('log').getByText(greeting, { exact: true })).toBeVisible({ timeout: 30000 });
    await pendingWrite;
    await page.locator('.bolt-project-chatbox textarea').fill(prompt);
    await page.getByRole('button', { name: 'Envoyer le message' }).click();
    await expect(page.getByRole('log').getByText(answer, { exact: true })).toBeVisible();
    await expect
      .poll(async () => {
        const res = await request.get(projectUrl + '/ai/conversations/' + conversation + '/messages', { headers });
        expect(res.ok()).toBe(true);

        const { messages } = await res.json();

        return messages
          .filter((m: { content: string }) => m.content === answer || m.content.includes(prompt))
          .map((m: { role: string }) => m.role);
      })
      .toEqual(['user', 'assistant']);
    expect(sends).toBe(1);
  } finally {
    release();
  }
});
