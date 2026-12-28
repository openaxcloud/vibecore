import { createServer, request as forward } from 'node:http';
import { expect, test } from '@playwright/test';

for (const language of ['fr', 'en']) {
  test(
    'recovers streamed replies and remote attachments across a stale 412 and reload ' + language,
    async ({ page, request, baseURL }) => {
      test.setTimeout(180000);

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
        { name: 'vibecore-lang', value: language, url: baseURL! },
      ]);

      const tab = language === 'en' ? await page.context().newPage() : page;
      const path = '/api/projects/' + projectId + '/ide-state';

      const phone = (page.viewportSize()?.width ?? 1280) < 600;

      const prompt =
        language === 'fr' ? 'Rédige une note pour Atlas [Model: mine]' : 'Write a note for Atlas [Language: French]';
      const fields = {
        experimental_attachments: [{ name: 'remote.txt', url: 'data:text/plain,remote', contentType: 'text/plain' }],
        metadata: { review: 'remote' },
      };

      const partial = 'Compte rendu';
      const answer = partial + ' terminé pour Atlas.';

      let finish!: () => void;

      const gate = new Promise<void>((resolve) => {
        finish = resolve;
      });

      /*
       * Deliver real HTTP chunks without contacting a paid provider. Only
       * generation uses this fixture. Both IDE writers use the app's API.
       */
      const origin = new URL(baseURL!);

      if (!['localhost', '127.0.0.1'].includes(origin.hostname) || origin.protocol !== 'http:') {
        throw new Error('The streaming fixture requires a local HTTP app');
      }

      let release!: () => void;

      const switched = new Promise<void>((resolve) => {
        release = resolve;
      });

      let lost = false;

      const writes: { version: string | undefined; status: number }[] = [];

      /*
       * Cut the connection only after the server committed a partial answer
       * and another conditional save extended it. The browser must retry with
       * its stale version and recover through the real 412 response.
       */
      const stream = createServer(async (req, res) => {
        if (req.url !== '/api/chat') {
          const observe = req.url === path && req.method === 'PUT' && !req.headers['x-test-sample'];
          const chunks: Buffer[] = [];

          if (observe) {
            req.on('data', (chunk: Buffer) => chunks.push(chunk));
          }

          const upstream = forward(
            {
              hostname: origin.hostname,
              port: origin.port,
              path: req.url,
              method: req.method,
              headers: req.headers,
            },
            (response) => {
              if (observe) {
                writes.push({ version: req.headers['if-match'], status: response.statusCode! });

                const rows = JSON.parse(Buffer.concat(chunks).toString()).state.chat?.messages ?? [];
                const sample = rows.find((row: { content: string }) => row.content === partial);

                if (!lost && sample && response.statusCode === 200) {
                  lost = true;
                  response.resume();

                  const user = rows.find((row: { role: string }) => row.role === 'user');

                  const next = [
                    { ...user, ...fields },
                    { ...sample, content: partial + ' terminé' },
                  ];

                  if (tab !== page) {
                    next.push({ id: 'remote', role: 'user', content: 'Another tab' });
                  }

                  void tab
                    .evaluate(
                      async ({ path, etag, next }) => {
                        const result = await fetch(path, {
                          method: 'PUT',
                          headers: { 'content-type': 'application/json', 'if-match': etag, 'x-test-sample': '1' },
                          body: JSON.stringify({ state: { chat: { messages: next } } }),
                        });
                        return result.status;
                      },
                      { path, etag: response.headers.etag!, next },
                    )
                    .then(
                      (status) => {
                        if (status === 200) {
                          finish();
                        }

                        res.destroy();
                      },
                      () => res.destroy(),
                    );

                  return;
                }
              }

              if (phone && observe && response.statusCode === 412) {
                void switched.then(() => {
                  res.writeHead(response.statusCode!, response.headers);
                  response.pipe(res);
                });
                return;
              }

              res.writeHead(response.statusCode!, response.headers);
              response.pipe(res);
            },
          );
          res.on('close', () => upstream.destroy());
          upstream.on('error', () => res.destroy());
          req.pipe(upstream);

          return;
        }

        req.resume();
        res.writeHead(200, {
          'content-type': 'text/plain',
          'x-vercel-ai-data-stream': 'v1',
          'cache-control': 'no-store',
        });

        const frame = (key: string, value: unknown) => res.write(key + ':' + JSON.stringify(value) + '\n');

        // Force the first network read before the terminal frame on WebKit.
        res.write('f:' + JSON.stringify({ messageId: crypto.randomUUID() }) + ' '.repeat(4096) + '\n');
        frame('0', partial);
        await gate;
        frame('0', answer.slice(partial.length));
        frame('8', [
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
        ]);
        frame('d', { finishReason: 'stop', usage: { promptTokens: 0, completionTokens: 0 } });
        res.end();
      });
      await new Promise<void>((resolve) => stream.listen(0, '127.0.0.1', resolve));

      const addr = stream.address();

      if (!addr || typeof addr === 'string') {
        throw Error();
      }

      const proxy = new URL(origin);
      proxy.port = String(addr.port);

      try {
        if (tab !== page) {
          await tab.goto(new URL(path, proxy).href);
        }

        await page.goto(proxy.href + 'projects/' + projectId + '/ide', { waitUntil: 'domcontentloaded' });

        const log = page.getByRole('log');
        await expect(log.getByText(greeting, { exact: true })).toBeVisible({ timeout: 55000 });
        await page.locator('.bolt-project-chatbox textarea').fill(prompt);
        await page.getByRole('button', { name: language === 'fr' ? 'Envoyer le message' : 'Send message' }).click();

        await expect.poll(() => writes.some((write) => write.status === 412), { timeout: 45000 }).toBe(true);

        const mobile = page.getByTestId('mobile-bottom-navigation');
        const preview = mobile.getByTestId('tab-preview');

        if (phone) {
          await preview.tap();
          await expect(preview).toHaveAttribute('aria-pressed', 'true');
          await page.screenshot({ path: test.info().outputPath('during-412.png') });
        } else {
          await expect(log.getByText(answer, { exact: true })).toBeVisible({ timeout: 35000 });
        }

        release();
        await expect
          .poll(
            async () => {
              const response = await request.get(projectUrl + '/ide-state', { headers });
              return (await response.json()).ideState.state.chat.messages
                .map((m: { content: string }) => m.content)
                .filter((c: string) => c.startsWith(partial) || c === 'Another tab');
            },
            { timeout: 35000 },
          )
          .toEqual(tab === page ? [answer] : [answer, 'Another tab']);
        expect(writes.every((write) => write.version)).toBe(true);
        expect(writes.filter((write) => write.status === 412)).toHaveLength(1);
        await expect(page.locator('dialog[open]')).toHaveCount(0);

        const saved = await request.get(projectUrl + '/ide-state', { headers });
        const rows = (await saved.json()).ideState.state.chat.messages as { id: string; content: string }[];
        expect(rows.filter((row) => row.content.includes(prompt))).toHaveLength(1);
        expect(new Set(rows.map((row) => row.id)).size).toBe(rows.length);
        expect(rows.find((row) => row.content.includes(prompt))).toMatchObject(fields);

        if (phone) {
          await expect(preview).toHaveAttribute('aria-pressed', 'true');
        }

        await page.reload({ waitUntil: 'domcontentloaded' });

        if (phone) {
          await mobile.getByTestId('tab-agent').tap();
        }

        await expect(page.locator('dialog[open]')).toHaveCount(0);

        if (tab !== page) {
          await expect(log.getByText('Another tab', { exact: true })).toBeVisible({ timeout: 45000 });
        }

        await expect(log.getByText(answer, { exact: true })).toBeVisible({ timeout: 45000 });
        await expect(log.getByText(prompt, { exact: true })).toBeVisible();
        await expect(log).not.toContainText('vibecore_agent_request');

        const fresh = await request.get(projectUrl + '/ide-state', { headers });
        expect(
          (await fresh.json()).ideState.state.chat.messages.find((row: { content: string }) =>
            row.content.includes(prompt),
          ),
        ).toMatchObject(fields);
      } finally {
        release();
        finish();
        await test.info().attach('writes', { body: JSON.stringify(writes), contentType: 'application/json' });
        await test.info().attach('chat-' + language, {
          body: await page.screenshot({ path: test.info().outputPath('chat.png') }),
          contentType: 'image/png',
        });
        stream.close();
        stream.closeAllConnections();
      }
    },
  );
}
