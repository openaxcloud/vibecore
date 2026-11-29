import { createHash } from 'node:crypto';
import { expect, test } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

const partial = 'Draft note';
const recovered = 'Draft note, recovered in full.';
const nextReply = 'The next note is ready.';

for (const action of ['reload', 'send'] as const) {
  test(`a recovered project turn survives immediate ${action} without duplicate messages`, async ({
    page,
    request,
    baseURL,
  }) => {
    test.setTimeout(90000);

    const api = process.env.SAAS_API_URL ?? 'http://127.0.0.1:3001';

    const registered = await request.post(api + '/auth/register', {
      data: { email: `recover-${crypto.randomUUID()}@local.test`, password: 'Password123!', name: 'Recovery QA' },
    });
    expect(registered.ok()).toBe(true);

    const { token, organization } = await registered.json();
    const headers = { authorization: 'Bearer ' + token };

    const created = await request.post(`${api}/orgs/${organization.id}/projects`, {
      headers,
      data: { name: 'Recovery test' },
    });
    expect(created.ok()).toBe(true);

    const { project } = await created.json();
    const greeting = 'Ready for notes';
    const stateUrl = `${api}/projects/${project.id}/ide-state`;

    const seeded = await request.put(stateUrl, {
      headers,
      data: { state: { chat: { messages: [{ id: 'welcome', role: 'assistant', content: greeting }] } } },
    });
    expect(seeded.ok()).toBe(true);
    await page.context().addCookies([{ name: 'vc_session', value: token, url: baseURL!, httpOnly: true }]);

    // Substitute only the model stream. Project state and transcript writes use the test API.
    await page.addInitScript(
      ({ partial, nextReply }) => {
        const nativeFetch = window.fetch.bind(window);

        window.fetch = (input, init) => {
          if (new URL(input instanceof Request ? input.url : String(input), location.href).pathname !== '/api/chat') {
            return nativeFetch(input, init);
          }

          const count = Number(sessionStorage.getItem('chat-posts') ?? 0) + 1;
          sessionStorage.setItem('chat-posts', String(count));

          const body = JSON.parse(String(init?.body));
          const assistant = crypto.randomUUID();

          const stream = new ReadableStream({
            start(controller) {
              const frame = (type: string, data: unknown) =>
                controller.enqueue(new TextEncoder().encode(type + ':' + JSON.stringify(data) + '\n'));
              frame('f', { messageId: assistant });
              frame('0', count === 1 ? partial : nextReply);

              if (count === 1) {
                sessionStorage.setItem(
                  'first-turn',
                  JSON.stringify({
                    conversation: body.conversationId,
                    user: body.messages.at(-1).id,
                    assistant,
                  }),
                );
                window.addEventListener(
                  'disconnect-test-stream',
                  () => controller.error(new TypeError('Failed to fetch')),
                  { once: true },
                );
              } else {
                sessionStorage.setItem(
                  'next-context',
                  JSON.stringify(
                    body.messages
                      .filter((m: { role: string }) => m.role === 'assistant')
                      .map((m: { content: string }) => m.content),
                  ),
                );
                frame('d', { finishReason: 'stop', usage: { promptTokens: 0, completionTokens: 0 } });
                controller.close();
              }
            },
          });

          return Promise.resolve(new Response(stream, { headers: { 'x-vercel-ai-data-stream': 'v1' } }));
        };
      },
      { partial, nextReply },
    );

    const history = page.getByRole('log');

    const send = async (prompt: string) => {
      await page.locator('.bolt-project-chatbox textarea').fill(prompt);
      await page.getByRole('button', { name: 'Send message', exact: true }).click();
    };

    const first = 'Write a note';
    const second = 'Write another note';
    await page.goto(`/projects/${project.id}/ide`, { waitUntil: 'domcontentloaded' });
    await expect(history.getByText(greeting)).toBeVisible({ timeout: 30000 });
    await send(first);
    await expect(history.getByText(partial, { exact: true })).toBeVisible();

    const { conversation, user, assistant } = await page.evaluate(() =>
      JSON.parse(sessionStorage.getItem('first-turn')!),
    );

    const endpoint = `${api}/projects/${project.id}/ai/conversations/${conversation}`;

    // The test provider finishes on the server while the browser loses its stream.
    const finished = await request.put(endpoint + '/transcript', {
      headers,
      data: {
        messages: [
          { clientId: user, role: 'user', content: first },
          {
            clientId: assistant,
            role: 'assistant',
            content: recovered,
            terminalReceipt: {
              type: 'streamTerminal',
              status: 'complete',
              reason: 'finished',
              finishReason: 'stop',
              segments: 1,
              fileActions: 0,
              openActions: 0,
              openArtifacts: 0,
              contentSha256: createHash('sha256').update(recovered).digest('hex'),
            },
          },
        ],
      },
    });
    expect(finished.ok()).toBe(true);
    await page.evaluate(() => window.dispatchEvent(new Event('disconnect-test-stream')));
    await expect(history.getByText(recovered, { exact: true })).toBeVisible({ timeout: 20000 });

    // Reload or send can happen on the very next browser task, before the debounced PUT.
    const cached = await page.evaluate((id) => {
      const state = JSON.parse(localStorage.getItem('vibecore.projectIdeMemory:' + id) ?? '{}');
      return state.chat?.messages
        ?.filter((m: { role: string }) => m.role === 'assistant')
        .map((m: { content: string }) => m.content);
    }, project.id);
    expect(cached).toContain(recovered);

    if (action === 'send') {
      await send(second);
      await expect(history.getByText(nextReply, { exact: true })).toBeVisible();
      expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('next-context')!))).toEqual([
        greeting,
        recovered,
      ]);
    }

    await page.reload({ waitUntil: 'domcontentloaded' });

    const expected = action === 'reload' ? [first, recovered] : [first, recovered, second, nextReply];

    for (const content of expected) {
      await expect(history.getByText(content, { exact: true })).toHaveCount(1);
    }
    expect(await page.evaluate(() => sessionStorage.getItem('chat-posts'))).toBe(action === 'reload' ? '1' : '2');

    const readContents = async (url: string) => {
      const response = await request.get(url, { headers });
      expect(response.ok()).toBe(true);

      const payload = await response.json();
      const messages = payload.messages ?? payload.ideState.state.chat.messages;

      return expected.map(
        (text) =>
          messages.filter(
            (message: { role: string; content: string }) =>
              message.role === (text === first || text === second ? 'user' : 'assistant') &&
              message.content.includes(text),
          ).length,
      );
    };
    await expect.poll(() => readContents(stateUrl)).toEqual(expected.map(() => 1));
    await expect.poll(() => readContents(endpoint + '/messages')).toEqual(expected.map(() => 1));
  });
}
