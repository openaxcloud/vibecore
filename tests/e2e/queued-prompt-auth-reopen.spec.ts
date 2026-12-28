import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

import JSZip from 'jszip';

test.use({ serviceWorkers: 'block' });

async function createQueuedProject(request: APIRequestContext, page: Page, baseURL: string) {
  const api = process.env.SAAS_API_URL ?? 'http://127.0.0.1:3001';

  const registration = await request.post(`${api}/auth/register`, {
    data: { email: `reopen-${crypto.randomUUID()}@local.test`, password: 'Password123!', name: 'Reopen QA' },
  });
  expect(registration.ok()).toBe(true);

  const { token, organization } = await registration.json();
  const headers = { authorization: `Bearer ${token}` };
  const prompt = 'Build the synthetic reopen fixture';

  const creation = await request.post(`${api}/orgs/${organization.id}/projects/from-ai`, {
    headers,
    data: { name: 'Queued prompt reopen', prompt },
  });
  expect(creation.ok()).toBe(true);

  const { project } = await creation.json();
  const stateUrl = `${api}/projects/${project.id}/ide-state`;
  const state = async () => (await (await request.get(stateUrl, { headers })).json()).ideState.state.chat;
  const initial = (await state()).pendingPrompt;

  await page.context().addCookies([{ name: 'vc_session', value: token, url: baseURL, httpOnly: true }]);

  return { project, prompt, initial, state, api, headers };
}

test('a rejected provider key leaves the initial prompt available without replay on reopen', async ({
  page,
  request,
  baseURL,
}) => {
  test.setTimeout(120_000);

  const { project, prompt, initial, state } = await createQueuedProject(request, page, baseURL!);

  let requests = 0;
  await page.context().route(
    (url) => url.pathname === '/api/chat',
    async (route) => {
      requests += 1;
      await route.fulfill({
        status: 401,
        json: { message: 'Synthetic rejected provider key', statusCode: 401 },
      });
    },
  );

  await page.goto(`/projects/${project.id}/ide`, { waitUntil: 'domcontentloaded' });
  await expect.poll(async () => (await state()).manualRetryPromptId, { timeout: 60_000 }).toBe(initial.id);
  expect(requests).toBe(1);
  expect((await state()).pendingPrompt.prompt).toBe(prompt);

  for (let reopen = 0; reopen < 2; reopen++) {
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('button', { name: 'Try again' }).first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText(prompt, { exact: true }).filter({ visible: true })).toHaveCount(1, { timeout: 30_000 });
  }

  expect(requests).toBe(1);
  await page.getByRole('button', { name: 'Try again' }).first().click();
  await expect.poll(() => requests).toBe(2);
  await expect(page.getByText(prompt, { exact: true }).filter({ visible: true })).toHaveCount(1);
});

test('an unavailable first turn waits for one explicit retry in the same conversation', async ({
  page,
  request,
  baseURL,
}) => {
  test.setTimeout(90_000);

  const { project, initial, state } = await createQueuedProject(request, page, baseURL!);
  const requests: { conversationId: string; messages: { id: string; role: string }[] }[] = [];
  await page.route('**/api/chat', async (route) => {
    requests.push(route.request().postDataJSON());

    if (requests.length === 1) {
      await route.fulfill({ status: 503, json: { error: 'Temporarily unavailable' } });
      return;
    }

    const frame = (prefix: string, data: unknown) => prefix + ':' + JSON.stringify(data) + '\n';
    await route.fulfill({
      headers: { 'content-type': 'text/plain', 'x-vercel-ai-data-stream': 'v1' },
      body: frame('0', 'Synthetic assistant reply') + frame('d', { finishReason: 'stop' }),
    });
  });
  await page.goto(`/projects/${project.id}/ide`);

  const retry = page.getByRole('alert').getByRole('button', { name: 'Try again' }).filter({ visible: true }).first();
  await expect(retry).toBeVisible({ timeout: 30000 });
  await expect.poll(async () => (await state()).manualRetryPromptId).toBe(initial.id);
  await page.reload();
  await expect(retry).toBeVisible({ timeout: 30000 });
  expect(requests).toHaveLength(1);
  await retry.click();
  await expect(page.getByText('Synthetic assistant reply', { exact: true }).first()).toBeVisible();
  expect(requests).toHaveLength(2);

  const users = (index: number) => requests[index].messages.filter((message) => message.role === 'user');
  expect(users(0)).toHaveLength(1);
  expect(users(1)).toEqual(users(0));
  expect(requests[0].conversationId).toBeTruthy();
  expect(requests[1].conversationId).toBe(requests[0].conversationId);
});

for (const storageRefused of [false, true]) {
  test(`a failed follow-up after Stop remains recoverable (writes refused: ${storageRefused})`, async ({
    page,
    request,
    baseURL,
    browserName,
  }) => {
    test.setTimeout(120_000);

    const { project, prompt, initial, state } = await createQueuedProject(request, page, baseURL!);

    let requests = 0;
    await page.route('**/api/chat', () => {
      // Hold the synthetic response open until the user stops it.
      requests += 1;
    });
    await page.goto(`/projects/${project.id}/ide`, { waitUntil: 'domcontentloaded' });
    await expect.poll(() => requests, { timeout: 60_000 }).toBe(1);

    const stop = page.getByRole('button', { name: 'Stop generation', exact: true }).filter({ visible: true }).first();
    await stop.click();
    await expect(stop).toBeHidden();
    await expect
      .poll(async () => (await state()).consumedPrompt)
      .toMatchObject({
        id: initial.id,
        prompt,
        reason: 'cancelled',
      });
    expect((await state()).pendingPrompt).toBeNull();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByText(prompt, { exact: true }).filter({ visible: true })).toHaveCount(1, { timeout: 30_000 });

    const followUp = 'Describe the synthetic fixture in one sentence';
    await page.unroute('**/api/chat');
    await page.route('**/api/chat', (route) => {
      requests += 1;
      return route.fulfill({ status: 401, json: { message: 'Synthetic rejected provider key', statusCode: 401 } });
    });

    const composer = page.locator('.bolt-project-chatbox textarea:visible').first();

    if (storageRefused) {
      await page.evaluate(() => {
        const write = Storage.prototype.setItem;

        Storage.prototype.setItem = function (key, value) {
          if (this === localStorage && key.startsWith('vibecore.projectIdeMemory:')) {
            throw new DOMException('Synthetic storage refusal', 'QuotaExceededError');
          }

          return write.call(this, key, value);
        };
      });
      await page.route(/\/(?:ide-state|transcript)$/, (route) =>
        route.request().method() === 'PUT'
          ? route.fulfill({ status: 503, json: { error: 'Synthetic save refusal' } })
          : route.fallback(),
      );
    }

    await composer.fill(followUp);
    await composer.press('Enter');
    await expect(page.getByText('Authentication error', { exact: true }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Try again' }).first()).toBeVisible();

    if (storageRefused) {
      const alert = page.getByRole('alert').filter({ visible: true }).first();
      await expect(alert).toContainText('Copy your prompt before reloading.');
      await page.evaluate(() => {
        Object.defineProperty(navigator, 'clipboard', {
          configurable: true,
          value: { writeText: () => Promise.reject(new DOMException('Denied', 'NotAllowedError')) },
        });
      });
      await alert.getByRole('button', { name: 'Copy prompt' }).click();

      await expect(alert.getByRole('status')).toContainText('Use the Copy command on the selected text');

      const selection = await alert
        .getByRole('textbox')
        .evaluate((element: HTMLTextAreaElement) => element.value.slice(element.selectionStart, element.selectionEnd));
      expect(selection === followUp).toBe(true);
      expect(requests).toBe(2);

      return;
    }

    if (browserName === 'chromium') {
      await page
        .context()
        .grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(baseURL!).origin });
      await page.evaluate(() => navigator.clipboard.writeText(''));

      await page.getByRole('button', { name: 'Copy prompt' }).click();
      await expect
        .poll(() => page.evaluate(async (text) => (await navigator.clipboard.readText()) === text, followUp))
        .toBe(true);
      await composer.focus();
      await composer.press('ControlOrMeta+v');
      await expect.poll(async () => (await composer.inputValue()) === followUp).toBe(true);
    }

    await expect(page.getByText('Your prompt was saved to this project.', { exact: true })).toBeVisible();
    expect(requests).toBe(2);
    await page.reload({ waitUntil: 'domcontentloaded' });

    // The clipboard test pasted the same text into a separate, restorable composer draft.
    const history = page.getByRole('log').filter({ visible: true });
    await expect(history.getByText(followUp, { exact: true })).toHaveCount(1, {
      timeout: 30_000,
    });
    expect(requests).toBe(2);
  });
}

test('the next active turn clears the explicit stop notice', async ({ page, request, baseURL }) => {
  test.setTimeout(120_000);

  const { project } = await createQueuedProject(request, page, baseURL!);
  const notice = page.getByText('Stop requested. You can send a new message.', { exact: true });

  let requests = 0;

  await page.route('**/api/chat', () => {
    requests += 1;
  });
  await page.goto(`/projects/${project.id}/ide`, { waitUntil: 'domcontentloaded' });
  await expect.poll(() => requests, { timeout: 60_000 }).toBe(1);
  await expect(notice).toHaveCount(0);
  await page.getByRole('button', { name: 'Stop generation', exact: true }).filter({ visible: true }).first().click();
  await expect(notice).toBeVisible();

  const composer = page.locator('.bolt-project-chatbox textarea:visible').first();
  await composer.fill('Continue the synthetic example.');
  await composer.press('Enter');
  await expect.poll(() => requests).toBe(2);
  await expect(notice).toBeHidden({ timeout: 2000 });
});

test('a streamed file proposal persists only the completed contents', async ({ page, request, baseURL }) => {
  test.setTimeout(90_000);

  const { project } = await createQueuedProject(request, page, baseURL!);

  const chunks = [
    '<boltArtifact id="fixture" title="Synthetic file"><boltAction type="file" filePath="fixture.txt">',
    'Synthetic first line.\n',
    'Second line.\n',
    'Last line.\n',
    '</boltAction></boltArtifact>',
  ];
  await page.addInitScript((parts) => {
    const original = window.fetch.bind(window);

    window.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);

      if (url.pathname !== '/api/chat') {
        return original(input, init);
      }

      const encoder = new TextEncoder();

      const stream = new ReadableStream({
        async start(controller) {
          const frame = (type: string, value: unknown) =>
            controller.enqueue(encoder.encode(type + ':' + JSON.stringify(value) + '\n'));
          frame('f', { messageId: crypto.randomUUID() });

          for (const part of parts) {
            frame('0', part);
            await new Promise((resolve) => setTimeout(resolve, 400));
          }
          frame('d', { finishReason: 'stop', usage: { promptTokens: 0, completionTokens: 0 } });
          controller.close();
        },
      });

      return Promise.resolve(new Response(stream, { headers: { 'x-vercel-ai-data-stream': 'v1' } }));
    };
  }, chunks);

  const writes: string[] = [];
  page.on('request', (req) => {
    if (req.method() === 'PUT' && new URL(req.url()).pathname.includes('/agent-patch-proposals/')) {
      const body = req.postDataJSON();

      if (body.relativePath === 'fixture.txt' && body.status === 'pending') {
        writes.push(body.proposedContent);
      }
    }
  });
  await page.goto(`/projects/${project.id}/ide`, { waitUntil: 'domcontentloaded' });

  const complete = chunks.slice(1, -1).join('');
  await expect.poll(() => writes.includes(complete), { timeout: 60_000 }).toBe(true);
  await expect(page.getByTestId('project-agent-run-status')).toBeHidden();
  expect(writes).toEqual([complete]);
});

for (const interruption of ['stop', 'length', 'stalled restore'] as const) {
  const title =
    interruption === 'stalled restore'
      ? 'a stalled restore after truncation releases the queue for the next user prompt'
      : `a ${interruption} before file close keeps only the earlier completed file across reopen`;
  test(title, async ({ page, request, baseURL }) => {
    test.setTimeout(120_000);

    const missingMethods =
      interruption === 'stalled restore' ? ['any', 'timeout'] : [interruption === 'stop' ? 'any' : 'timeout'];
    await page.addInitScript((methods) => {
      for (const method of methods) {
        Object.defineProperty(AbortSignal, method, { configurable: true, value: undefined });
      }
    }, missingMethods);

    const { project, state, api, headers, prompt } = await createQueuedProject(request, page, baseURL!);
    const endpoint = api + '/projects/' + project.id;
    const completed = 'Completed synthetic text.\n';
    const userEdit = 'Later user revision.\n';

    const archive = async () => {
      const response = await request.get(endpoint + '/export/zip', { headers });
      expect(response.ok()).toBe(true);

      return JSZip.loadAsync(Buffer.from((await response.json()).archive.base64, 'base64'));
    };
    const readFile = async (path: string) => {
      const zip = await archive();
      const entry = Object.values(zip.files).find((file) => file.name === path || file.name.endsWith('/' + path));

      return entry?.async('string');
    };
    const openProposals = async () => {
      const response = await request.get(endpoint + '/agent-patch-proposals', { headers });
      expect(response.ok()).toBe(true);

      return (await response.json()).proposals as { relativePath: string; proposedContent: string }[];
    };

    await page.addInitScript(
      ({ text }) => {
        const original = window.fetch.bind(window);

        window.fetch = (input, init) => {
          const path = new URL(input instanceof Request ? input.url : String(input), location.href).pathname;

          if (path.endsWith('/agent-patch-proposals') && sessionStorage.getItem('fixture-stall')) {
            sessionStorage.setItem('fixture-restore-started', 'yes');
            return new Promise<Response>((_, reject) => {
              init?.signal?.addEventListener(
                'abort',
                () => {
                  sessionStorage.setItem('fixture-restore-aborted', 'yes');
                  reject(init.signal?.reason);
                },
                { once: true },
              );
            });
          }

          if (path !== '/api/chat') {
            return original(input, init);
          }

          sessionStorage.setItem(
            'fixture-dispatches',
            String(Number(sessionStorage.getItem('fixture-dispatches')) + 1),
          );

          const encoder = new TextEncoder();

          const stream = new ReadableStream({
            async start(controller) {
              const frame = (type: string, value: unknown) =>
                controller.enqueue(encoder.encode(type + ':' + JSON.stringify(value) + '\n'));
              frame('f', { messageId: crypto.randomUUID() });

              if (Number(sessionStorage.getItem('fixture-dispatches')) > 1) {
                frame(
                  '0',
                  '<boltArtifact id="new" title="New file"><boltAction type="file" filePath="next.txt">New turn.\n',
                );
                await new Promise((resolve) => setTimeout(resolve, 400));
                frame('0', '</boltAction></boltArtifact>');
                await new Promise((resolve) => setTimeout(resolve, 400));
                frame('d', { finishReason: 'stop', usage: { promptTokens: 0, completionTokens: 0 } });
                controller.close();

                return;
              }

              frame(
                '0',
                '<boltArtifact id="fixture" title="Synthetic files"><boltAction type="file" filePath="finished.txt">' +
                  text +
                  '</boltAction><boltAction type="file" filePath="unfinished.txt">Partial first line.\n',
              );
              window.addEventListener('fixture-continue', () => frame('0', 'Partial second line.\n'), { once: true });
              window.addEventListener(
                'fixture-length',
                () => {
                  frame('d', { finishReason: 'length', usage: { promptTokens: 0, completionTokens: 0 } });
                  controller.close();
                },
                { once: true },
              );
              init?.signal?.addEventListener(
                'abort',
                () => controller.error(new DOMException('Stopped', 'AbortError')),
                { once: true },
              );
            },
          });

          return Promise.resolve(new Response(stream, { headers: { 'x-vercel-ai-data-stream': 'v1' } }));
        };
      },
      { text: completed },
    );

    const writes: string[] = [];
    page.on('request', (req) => {
      if (req.method() === 'PUT' && new URL(req.url()).pathname.includes('/agent-patch-proposals/')) {
        writes.push(req.postDataJSON().relativePath);
      }
    });
    await page.goto(`/projects/${project.id}/ide`, { waitUntil: 'domcontentloaded' });

    const savedContent = async (path: string) =>
      (await openProposals()).find((proposal) => proposal.relativePath === path)?.proposedContent ??
      (await readFile(path));
    await expect.poll(() => savedContent('finished.txt'), { timeout: 60_000 }).toBe(completed);
    await page.evaluate(() => window.dispatchEvent(new Event('fixture-continue')));

    await expect
      .poll(async () => JSON.stringify((await state()).messages), { timeout: 15_000 })
      .toContain('Partial second line.');

    const run = page.getByTestId('project-agent-run-status');
    await expect(run).toBeVisible();

    if (interruption === 'stop') {
      await expect(run.getByRole('button')).toHaveCount(0);
      await page.getByRole('button', { name: 'Stop generation', exact: true }).click();
      await expect.poll(async () => (await state()).consumedPrompt?.reason).toBe('cancelled');
    } else {
      await page.evaluate(() => window.dispatchEvent(new Event('fixture-length')));
    }

    await expect(run).toBeHidden();
    expect(writes).toContain('finished.txt');
    expect(writes).not.toContain('unfinished.txt');
    expect(await openProposals()).not.toContainEqual(expect.objectContaining({ relativePath: 'unfinished.txt' }));
    expect(await readFile('unfinished.txt')).toBeUndefined();

    expect(await savedContent('finished.txt')).toBe(completed);

    const revision = new JSZip();
    revision.file('finished.txt', userEdit);

    const updated = await request.post(endpoint + '/files/import/zip', {
      headers,
      data: { zipBase64: await revision.generateAsync({ type: 'base64' }) },
    });
    expect(updated.ok()).toBe(true);
    expect(await readFile('finished.txt')).toBe(userEdit);

    const beforeReopen = [...writes];

    const stalled = interruption === 'stalled restore';

    if (stalled) {
      await page.evaluate(() => sessionStorage.setItem('fixture-stall', 'yes'));
    }

    const hydrated = stalled
      ? undefined
      : page.waitForResponse((resp) => new URL(resp.url()).pathname.endsWith('/agent-patch-proposals') && resp.ok());
    await page.reload({ waitUntil: 'domcontentloaded' });
    await hydrated;
    await expect(page.getByText(prompt, { exact: true }).filter({ visible: true })).toHaveCount(1);
    expect(await page.evaluate(() => sessionStorage.getItem('fixture-dispatches'))).toBe('1');
    expect(writes).toEqual(beforeReopen);
    expect(await readFile('finished.txt')).toBe(userEdit);
    expect(await readFile('unfinished.txt')).toBeUndefined();
    expect(await openProposals()).not.toContainEqual(expect.objectContaining({ relativePath: 'unfinished.txt' }));

    if (stalled) {
      await expect.poll(() => page.evaluate(() => sessionStorage.getItem('fixture-restore-started'))).toBe('yes');

      const composer = page.locator('.bolt-project-chatbox textarea');
      await composer.fill('Create the next synthetic file');
      await composer.press('Enter');
      await expect.poll(() => page.evaluate(() => sessionStorage.getItem('fixture-dispatches'))).toBe('2');
      await expect
        .poll(() => page.evaluate(() => sessionStorage.getItem('fixture-restore-aborted')), { timeout: 15_000 })
        .toBe('yes');
      await expect.poll(() => writes.includes('next.txt'), { timeout: 20_000 }).toBe(true);
      await expect.poll(async () => (await savedContent('next.txt'))?.trimEnd()).toBe('New turn.');
      expect(writes.filter((path) => path === 'finished.txt')).toEqual(
        beforeReopen.filter((path) => path === 'finished.txt'),
      );
      expect(await readFile('finished.txt')).toBe(userEdit);
    }
  });
}

for (const interveningSave of ['none', 'new bytes', 'same bytes', 'other path'] as const) {
  test(`a delayed confirmed ZIP preserves a preexisting file (intervening save: ${interveningSave})`, async ({
    page,
    request,
    baseURL,
  }) => {
    const { project, api, headers } = await createQueuedProject(request, page, baseURL!);
    const endpoint = `${api}/projects/${project.id}`;
    const path = 'finished.txt';
    const previous = 'Earlier saved file.\n';
    const accepted = 'Completed synthetic text.\n';
    const later = 'Later user revision.\n';
    const encode = (content: string, file = path) => new JSZip().file(file, content).generateAsync({ type: 'base64' });

    const save = async (content: string, file = path) => {
      const response = await request.post(endpoint + '/files/import/zip', {
        headers,
        data: { zipBase64: await encode(content, file) },
      });
      expect(response.status()).toBe(200);
    };
    const read = async (file = path) => {
      const response = await request.get(endpoint + '/export/zip', { headers });
      expect(response.status()).toBe(200);

      const zip = await JSZip.loadAsync((await response.json()).archive.base64, { base64: true });

      return zip.file(file)?.async('string');
    };
    await save(previous);
    expect(await read()).toBe(previous);

    const sourceVersion = (await (await request.get(endpoint + '/ide-state', { headers })).json()).ideState.version;
    await page.goto('/robots.txt');

    const routePath = `/api/projects/${project.id}/files/import/zip`;

    let release!: () => void;

    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('**' + routePath, async (route) => {
      await gate;
      await route.continue();
    });

    const arrival = page.waitForRequest((req) => new URL(req.url()).pathname === routePath);

    const pending = page.evaluate(
      async ({ url, body }) =>
        (
          await fetch(url, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          })
        ).status,
      {
        url: routePath,
        body: { zipBase64: await encode(accepted), previousContents: { [path]: previous }, sourceVersion },
      },
    );

    try {
      await arrival;

      if (interveningSave !== 'none') {
        const saved = interveningSave === 'same bytes' ? previous : later;
        const editedPath = interveningSave === 'other path' ? 'independent.txt' : path;
        await save(saved, editedPath);
        expect(await read(editedPath)).toBe(saved);
      }
    } finally {
      release();
    }

    const concurrentEdit = interveningSave === 'same bytes' || interveningSave === 'new bytes';
    expect(await pending).toBe(concurrentEdit ? 409 : 200);
    expect(await read()).toBe(!concurrentEdit ? accepted : interveningSave === 'same bytes' ? previous : later);

    if (interveningSave === 'other path') {
      expect(await read('independent.txt')).toBe(later);
    }
  });
}

for (const language of ['fr', 'en'] as const) {
  test(`late response after Stop preserves the next turn and draft (${language})`, async ({
    page,
    request,
    baseURL,
  }) => {
    test.setTimeout(120_000);

    const { project } = await createQueuedProject(request, page, baseURL!);
    await page.context().addCookies([{ name: 'vibecore-lang', value: language, url: baseURL! }]);

    const requests: import('@playwright/test').Route[] = [];
    await page.route('**/api/models**', (route) => route.fulfill({ status: 503, body: 'Offline fixture' }));
    await page.route('**/api/chat', (route) => {
      requests.push(route);
    });
    await page.goto(`/projects/${project.id}/ide`, { waitUntil: 'domcontentloaded' });
    await expect.poll(() => requests.length, { timeout: 60_000 }).toBe(1);

    const stop = page
      .getByRole('button', {
        name: language === 'fr' ? 'Arrêter la génération' : 'Stop generation',
        exact: true,
      })
      .filter({ visible: true })
      .first();
    const notice = page.getByText(
      language === 'fr'
        ? 'Arrêt demandé. Vous pouvez envoyer une nouvelle consigne.'
        : 'Stop requested. You can send a new message.',
      { exact: true },
    );

    const composer = page.locator('.bolt-project-chatbox textarea:visible').first();

    await stop.click();
    await expect(notice).toBeVisible();
    await composer.fill('Synthetic next turn');
    await composer.press('Enter');
    await expect.poll(() => requests.length).toBe(2);
    await expect(notice).toBeHidden();
    await composer.fill('Synthetic unsent draft');

    const reply = (content: string) => ({
      headers: { 'content-type': 'text/plain', 'x-vercel-ai-data-stream': 'v1' },
      body: '0:' + JSON.stringify(content) + '\nd:{"finishReason":"stop"}\n',
    });
    await requests[0].fulfill(reply('Synthetic stale answer'));
    await expect(stop).toBeEnabled();
    await expect(composer).toHaveValue('Synthetic unsent draft');
    await expect(page.getByText('Synthetic stale answer', { exact: true })).toHaveCount(0);
    await requests[1].fulfill(reply('Synthetic current answer'));
    await expect(page.getByText('Synthetic current answer', { exact: true }).first()).toBeVisible();
    await expect(stop).toBeHidden();

    const send = page
      .getByRole('button', {
        name: language === 'fr' ? 'Envoyer le message' : 'Send message',
        exact: true,
      })
      .filter({ visible: true })
      .first();
    await expect(send).toBeEnabled();
    await expect(composer).toHaveValue('Synthetic unsent draft');
    await expect(page.getByText('Synthetic stale answer', { exact: true })).toHaveCount(0);
    expect(requests).toHaveLength(2);
  });
}

async function openAttachmentComposer(request: APIRequestContext, page: Page, baseURL: string) {
  const { project } = await createQueuedProject(request, page, baseURL);
  const requests: import('@playwright/test').Route[] = [];
  await page.route('**/api/models**', (route) => route.fulfill({ status: 503, body: 'Offline fixture' }));
  await page.route('**/api/chat', (route) => {
    requests.push(route);
  });
  await page.goto(`/projects/${project.id}/ide`, { waitUntil: 'domcontentloaded' });
  await expect.poll(() => requests.length, { timeout: 60_000 }).toBe(1);

  const finish = (i: number) =>
    requests[i].fulfill({
      headers: { 'content-type': 'text/plain', 'x-vercel-ai-data-stream': 'v1' },
      body: `0:"Synthetic reply ${i}"\nd:{"finishReason":"stop"}\n`,
    });
  await finish(0);
  await expect(page.getByText('Synthetic reply 0', { exact: true }).first()).toBeVisible();

  const box = page.locator('.bolt-project-chatbox:visible').first();
  const input = box.locator('textarea');

  const image = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jWZkAAAAASUVORK5CYII=',
    'base64',
  );
  const attach = async (name: string) => {
    const chooser = page.waitForEvent('filechooser');
    await box.getByRole('button', { name: 'Attach images' }).click();
    await (await chooser).setFiles({ name, mimeType: 'image/png', buffer: image });
    await expect(box.getByRole('img', { name, exact: true })).toBeVisible();
  };
  const attached = (i: number) =>
    requests[i]
      .request()
      .postDataJSON()
      .messages.filter((m: { role: string }) => m.role === 'user')
      .at(-1)
      .experimental_attachments.map((a: { name: string }) => a.name);

  return { box, input, requests, finish, attach, attached };
}

test('images added during a reply belong only to the following draft', async ({ page, request, baseURL }) => {
  test.setTimeout(120_000);

  const { box, input, requests, finish, attach, attached } = await openAttachmentComposer(request, page, baseURL!);
  await attach('first.png');
  await input.fill('First image');
  await input.press('Enter');
  await expect.poll(() => requests.length).toBe(2);
  expect(attached(1)).toEqual(['first.png']);
  await attach('next.png');
  await input.fill('Next image');

  await finish(1);
  await expect(page.getByText('Synthetic reply 1', { exact: true }).first()).toBeVisible();
  await expect(box.getByRole('img', { name: 'next.png', exact: true })).toBeVisible();
  await expect(box.getByRole('img', { name: 'first.png', exact: true })).toHaveCount(0);
  await expect(input).toHaveValue('Next image');
  await input.press('Enter');
  await expect.poll(() => requests.length).toBe(3);
  expect(attached(2)).toEqual(['next.png']);
  await finish(2);
  await expect(box.getByRole('img', { name: 'next.png', exact: true })).toHaveCount(0);
});

test('local preparation failure keeps the unsent attachment', async ({ page, request, baseURL }) => {
  test.setTimeout(120_000);

  const { box, input, requests, attach, attached, finish } = await openAttachmentComposer(request, page, baseURL!);
  await attach('original.png');
  await input.fill('Synthetic preparation failure');
  await page.evaluate(() => {
    const nativeRead = FileReader.prototype.readAsDataURL;

    FileReader.prototype.readAsDataURL = function () {
      FileReader.prototype.readAsDataURL = nativeRead;
      console.info('synthetic file read refused');
      throw new DOMException('Synthetic unreadable attachment', 'NotReadableError');
    };
  });

  const failed = page.waitForEvent('console', (message) => message.text() === 'synthetic file read refused');
  await input.press('Enter');
  await failed;
  expect(requests).toHaveLength(1);
  await expect(box.getByRole('img', { name: 'original.png' })).toBeVisible();
  await input.fill('Explicit retry');
  await input.press('Enter');
  await expect.poll(() => requests.length).toBe(2);
  expect(attached(1)).toEqual(['original.png']);
  await finish(1);
});

test('an image added during local file preparation survives Stop and the next send', async ({
  page,
  request,
  baseURL,
}) => {
  test.setTimeout(120_000);

  const { box, input, requests, attach, attached, finish } = await openAttachmentComposer(request, page, baseURL!);
  await attach('first.png');

  const readHeld = page.waitForEvent('console', (message) => message.text() === 'synthetic file read held');
  await page.evaluate(() => {
    const read = FileReader.prototype.readAsDataURL;

    FileReader.prototype.readAsDataURL = function (file) {
      FileReader.prototype.readAsDataURL = read;
      window.addEventListener('release-synthetic-read', () => read.call(this, file), { once: true });
      console.info('synthetic file read held');
    };
  });
  await input.fill('First image');
  await input.press('Enter');
  await readHeld;
  expect(requests).toHaveLength(1);
  await attach('second.png');
  await input.fill('Next draft');
  await page.evaluate(() => window.dispatchEvent(new Event('release-synthetic-read')));
  await expect.poll(() => requests.length).toBe(2);
  expect(attached(1)).toEqual(['first.png']);
  await box.getByRole('button', { name: 'Stop generation' }).click();
  await expect(input).toHaveValue('Next draft');
  await expect(box.getByRole('img', { name: 'second.png', exact: true })).toBeVisible();
  await input.press('Enter');
  await expect.poll(() => requests.length).toBe(3);
  expect(attached(2)).toEqual(['second.png']);
  await finish(2);
  await expect(box.getByRole('img', { name: 'second.png', exact: true })).toHaveCount(0);
});

test('editing a past request preserves the conversation and lets me keep my draft', async ({
  page,
  request,
  baseURL,
}) => {
  const { input, requests } = await openAttachmentComposer(request, page, baseURL!);
  const row = page.locator('.bolt-chat-message-row-user:visible').first();
  const answer = page.getByText('Synthetic reply 0', { exact: true }).first();

  const edit = async () => {
    await row.press('Shift+F10');
    await page.getByRole('button', { name: 'Edit and resend this message', exact: true }).click();
  };

  await input.fill('Érable 🌿');
  await edit();

  const dialog = page.getByRole('dialog', { name: 'Add to your draft?' });
  await expect(dialog).toBeVisible();
  await dialog.press('Escape');
  await expect(input).toHaveValue('Érable 🌿');
  await expect(input).toBeFocused();
  await expect(answer).toBeVisible();
  await edit();
  await dialog.getByRole('button', { name: 'Add to draft' }).click();
  await expect(input).toHaveValue('Érable 🌿\n\nBuild the synthetic reopen fixture');
  await expect(answer).toBeVisible();
  await input.fill('');
  await edit();
  await expect(input).toHaveValue('Build the synthetic reopen fixture');
  await expect(answer).toBeVisible();
  expect(requests).toHaveLength(1);
});

test('the narrow Agent header and Stop notice leave the response readable', async ({ page, request, baseURL }) => {
  await page.setViewportSize({ width: 320, height: 680 });

  const { project } = await createQueuedProject(request, page, baseURL!);

  let turns = 0;

  await page.route('**/api/models**', (route) => route.fulfill({ status: 503, body: 'Offline fixture' }));
  await page.route('**/api/chat', () => {
    turns += 1;
  });
  await page.goto(`/projects/${project.id}/ide?panel=agent`, { waitUntil: 'domcontentloaded' });

  const stop = page.getByRole('button', { name: 'Stop generation', exact: true }).filter({ visible: true }).first();
  await expect.poll(() => turns, { timeout: 60_000 }).toBe(1);
  await expect(stop).toBeEnabled();

  const title = page.getByTestId('mobile-header-title-search');
  await expect(title.locator('small')).toBeVisible();

  for (const selector of ['small', 'strong']) {
    expect(await title.locator(selector).evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  }
  await stop.click();
  await expect(
    page
      .locator('.bolt-project-agent-transcript:visible')
      .getByText('Stop requested. You can send a new message.', { exact: true }),
  ).toBeVisible();
  expect(turns).toBe(1);
});
