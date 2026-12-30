import { expect, test } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

test('mobile chat preserves one stream over suspension and honours stop and timeout', async ({
  page,
  request,
  baseURL,
}) => {
  test.setTimeout(300_000);

  const api = process.env.SAAS_API_URL ?? 'http://127.0.0.1:3001';

  test.skip(
    ![baseURL, api].every((base) => base && ['localhost', '127.0.0.1'].includes(new URL(base).hostname)),
    'Local stack only',
  );

  const registration = await request.post(api + '/auth/register', {
    data: { email: `manual-${crypto.randomUUID()}@local.test`, password: 'Password123!', name: 'Manual QA' },
  });
  expect(registration.ok()).toBe(true);

  const { token, organization } = await registration.json();
  const headers = { authorization: 'Bearer ' + token };

  const creation = await request.post(`${api}/orgs/${organization.id}/projects`, {
    headers,
    data: { name: 'Manual transcript proof' },
  });
  expect(creation.ok()).toBe(true);

  const { project } = await creation.json();

  // A restored greeting appears only after the live composer replaces the loading shell.
  const greeting = 'Synthetic project ready';

  const seeded = await request.put(`${api}/projects/${project.id}/ide-state`, {
    headers,
    data: { state: { chat: { messages: [{ id: 'welcome', role: 'assistant', content: greeting }] } } },
  });
  expect(seeded.ok()).toBe(true);
  await page.context().addCookies([{ name: 'vc_session', value: token, url: baseURL!, httpOnly: true }]);

  await page.context().route('**/api/chat', (route) => route.abort());
  await page.context().addInitScript(() => {
    const original = window.fetch.bind(window);

    window.fetch = (input, init) => {
      const path = new URL(input instanceof Request ? input.url : String(input), location.href).pathname;

      if (path !== '/api/chat') {
        return original(input, init);
      }

      const turn = Number(localStorage.getItem('turns')) + 1;
      localStorage.setItem('turns', String(turn));

      const body = JSON.parse(String(init?.body));
      localStorage.setItem(
        'request' + turn,
        JSON.stringify({ conversation: body.conversationId, user: body.messages.at(-1).id }),
      );

      const stream = new ReadableStream({
        start(controller) {
          const frame = (type: string, value: unknown) =>
            controller.enqueue(new TextEncoder().encode(type + ':' + JSON.stringify(value) + '\n'));
          frame('f', { messageId: crypto.randomUUID() });
          localStorage.setItem('start' + turn, String(Date.now()));
          frame('0', 'Reply number ' + turn);
          window.addEventListener('drop', () => controller.error(new TypeError('Load failed')), { once: true });
          window.addEventListener('delta', () => frame('0', ' continued'), { once: true });
          init?.signal?.addEventListener('abort', () => {
            localStorage.setItem('elapsed' + turn, String(Date.now() - Number(localStorage.getItem('start' + turn))));
            localStorage.setItem('abort' + turn, 'yes');
            controller.error(new DOMException('Aborted', 'AbortError'));
          });
        },
      });

      return Promise.resolve(new Response(stream, { headers: { 'x-vercel-ai-data-stream': 'v1' } }));
    };
  });

  const composer = page.locator('.bolt-project-chatbox textarea');

  const send = async (prompt: string) => {
    await composer.fill(prompt);
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
  };

  const url = '/projects/' + project.id + '/ide';
  await page.clock.install();
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await expect(composer).toBeVisible({ timeout: 70000 });
  await expect(page.getByRole('log').getByText(greeting)).toBeVisible({ timeout: 40000 });

  const before = performance.now();
  await send('First synthetic prompt');
  await expect(page.getByText('Reply number 1', { exact: true })).toBeVisible({ timeout: 30000 });
  console.log('send through first visible fragment (wall ms)', Math.round(performance.now() - before));

  const stop = page.getByRole('button', { name: 'Stop generation', exact: true });
  const abort = () => page.evaluate(() => localStorage.getItem('abort1'));
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.clock.fastForward(90000);
  expect(await abort()).toBeNull();
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.clock.fastForward(12000);
  await expect(stop).toBeVisible();

  for (const [pause, resume] of [
    ['pagehide', 'pageshow'],
    ['offline', 'online'],
  ]) {
    await page.evaluate((e) => window.dispatchEvent(new Event(e)), pause);
    await page.clock.fastForward(90000);
    expect(await abort()).toBeNull();
    await page.evaluate((e) => window.dispatchEvent(new Event(e)), resume);
    await page.clock.fastForward(12000);
    await expect(stop).toBeVisible();
  }

  const delta = performance.now();
  await page.evaluate(() => window.dispatchEvent(new Event('delta')));
  await expect(page.getByText('Reply number 1 continued', { exact: true })).toBeVisible();
  console.log('next fragment through visible text (wall ms)', Math.round(performance.now() - delta));
  expect(await page.evaluate(() => localStorage.getItem('turns'))).toBe('1');
  await stop.click();
  await expect.poll(abort).toBe('yes');
  await expect(page.getByTestId('agent-stop-notice')).toBeVisible();
  await send('Second synthetic prompt');
  await expect(page.getByText('Reply number 2', { exact: true })).toBeVisible();

  for (let i = 0; i < 6; i++) {
    await page.clock.fastForward(10000);
  }
  await page.clock.fastForward(1000);
  expect(await page.evaluate(() => localStorage.getItem('abort2'))).toBe('yes');
  await expect(stop).toBeHidden();

  const elapsed = await page.evaluate(() => Number(localStorage.getItem('elapsed2')));
  console.log('foreground silence through abort (simulated ms)', elapsed);
  expect(elapsed).toBeGreaterThanOrEqual(50000);
  expect(elapsed).toBeLessThan(62000);
  await send('Third synthetic prompt');
  await expect(page.getByText('Reply number 3', { exact: true })).toBeVisible();

  const { conversation, user } = await page.evaluate(() => JSON.parse(localStorage.getItem('request3')!));
  expect(conversation).toBeTruthy();

  const { createHash } = await import('node:crypto');

  const userId =
    'aimsg_' +
    createHash('sha256')
      .update(conversation + ':' + user)
      .digest('hex')
      .slice(0, 32);

  const complete = 'Reply number 3 received in order';

  let reads = 0;
  await page.context().route('**/ai/conversations/' + conversation + '/messages', async (route) => {
    if (route.request().method() !== 'GET') {
      return route.continue();
    }

    reads++;

    return route.fulfill({
      json: {
        messages: [
          { id: userId, role: 'user', content: 'Third synthetic prompt' },
          { id: 'aimsg_response', role: 'assistant', content: complete },
        ],
      },
    });
  });
  await page.evaluate(() => {
    window.dispatchEvent(new Event('offline'));
    window.dispatchEvent(new Event('drop'));
  });
  await expect(stop).toBeHidden();
  expect(reads).toBe(0);

  const reconnect = performance.now();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.getByText(complete, { exact: true })).toBeVisible();
  console.log('online through visible snapshot (wall ms)', Math.round(performance.now() - reconnect), 'GETs', reads);
  expect(reads).toBe(1);
  await expect(page.getByText(complete, { exact: true })).toHaveCount(1);
  expect(await page.evaluate(() => localStorage.getItem('turns'))).toBe('3');
  await send('Fourth synthetic prompt');
  await expect(page.getByText('Reply number 4', { exact: true })).toBeVisible();

  const other = await page.context().newPage();
  await other.goto(url, { waitUntil: 'domcontentloaded' });
  await expect(other.locator('.bolt-project-chatbox textarea')).toBeVisible({ timeout: 60000 });
  await expect(stop).toBeVisible();
  expect(await other.evaluate(() => localStorage.getItem('turns'))).toBe('4');
  await page.close();
  await other.reload({ waitUntil: 'domcontentloaded' });
  await expect(other.locator('.bolt-project-chatbox textarea')).toBeVisible({ timeout: 60000 });
  expect(await other.evaluate(() => localStorage.getItem('turns'))).toBe('4');
});
