import { expect, test } from '@playwright/test';

const api = process.env.SAAS_API_URL ?? 'http://127.0.0.1:3001';

const screens = [
  [390, 844, 'fr'],
  [320, 700, 'en'],
  [1366, 900, 'en'],
  [1440, 900, 'fr'],
] as const;

for (const [width, height, language, scenario] of screens.flatMap(([w, h, l]) =>
  ['history', 'new', ...(process.env.AGENT_LOCAL_VITE_FS ? ['applied'] : [])].map((f) => [w, h, l, f] as const),
)) {
  test(`${scenario} patch wall ${width} ${language}`, async ({ page, request, baseURL }, info) => {
    test.setTimeout(150000);
    test.skip(
      ![api, baseURL].every((url) => url && ['localhost', '127.0.0.1'].includes(new URL(url).hostname)),
      'Local stack only',
    );

    const fr = language === 'fr';
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());

      if (
        !['localhost', '127.0.0.1'].includes(url.hostname) ||
        url.pathname === '/api/chat' ||
        url.pathname.startsWith('/api/models')
      ) {
        return route.abort();
      }

      return route.continue();
    });

    if (scenario === 'applied') {
      /*
       * Local Vite only. The external WebContainer service is unavailable in offline tests.
       * Keep the real runtime adapter, parser, validation, proposal store and write/read-back checks.
       */
      await page.route('**/@webcontainer_api.js*', (route) =>
        route.fulfill({
          contentType: 'application/javascript',
          body: `
        const files = new Map();
        const normalize = name=>name.replace(/^\\.\\//,'').replace(/\\/$/,'');
        const fs = {
          async mkdir(){},
          async writeFile(name,value){files.set(normalize(name),value)},
          async readFile(name){
            if(!files.has(normalize(name))) throw new Error('ENOENT');
            return files.get(normalize(name))
          },
          async readdir(name){
            const dir=normalize(name);
            const prefix=dir==='.'?'':dir+'/';
            const children=new Map();
            for(const path of files.keys()){
              if(!path.startsWith(prefix)) continue;
              const parts=path.slice(prefix.length).split('/');
              children.set(parts[0],{name:parts[0],type:parts.length>1?'directory':'file'});
            }
            return [...children.values()];
          },
          watch(){return {close(){}}}
        };
        export const WebContainer={boot:async()=>({fs,workdir:'/home/project',on:()=>()=>{},setPreviewScript:async()=>{}})};
      `,
        }),
      );
    }

    await page.setViewportSize({ width, height });

    const registration = await request.post(api + '/auth/register', {
      data: { email: `wall-${crypto.randomUUID()}@local.test`, password: 'Password123!', name: 'Wall QA' },
    });
    expect(registration.ok(), String(registration.status())).toBeTruthy();

    const { token, organization, user } = await registration.json();
    const headers = { authorization: 'Bearer ' + token };

    const { project } = await (
      await request.post(api + '/orgs/' + organization.id + '/projects', { headers, data: { name: 'Wall QA' } })
    ).json();
    await page.context().addCookies([
      { name: 'vc_session', value: token, url: baseURL!, httpOnly: true },
      { name: 'vibecore-lang', value: language, url: baseURL! },
    ]);

    let count = 3;

    // WebKit can restore proposals directly from the API on reload.
    const endpoint = api + '/projects/' + project.id + '/agent-patch-proposals';

    const proposal = (i: number) => {
      const relativePath =
        ['src/App.test.tsx', 'src/components/ProductFilter.tsx'][i] ?? 'src/pages/confirmation-' + i + '.tsx';
      return {
        id: project.id + ':qa:' + i,
        actionId: String(i),
        artifactId: 'qa',
        messageId: 'prior',
        filePath: '/home/project/' + relativePath,
        relativePath,
        status: 'failed',
        error: 'Missing import: ./ProductFilter',
        originalContent: '',
        proposedContent: 'export default 1;',
        hunks: [
          {
            id: 'h',
            oldStart: 0,
            oldLines: 0,
            newStart: 1,
            newLines: 1,
            lines: [{ id: 'l', type: 'add', content: 'export default 1;' }],
          },
        ],
      };
    };

    const persistFailures = async (start: number) => {
      for (let i = start; i < count; i++) {
        const data = proposal(i);
        const saved = await request.put(endpoint + '/' + encodeURIComponent(data.id), { headers, data });
        expect(saved.status()).toBe(200);
      }

      const restored = await request.get(endpoint, { headers });
      expect(restored.status()).toBe(200);

      const { proposals } = await restored.json();
      expect(proposals).toHaveLength(count);
      expect(proposals).toEqual(
        expect.arrayContaining(Array.from({ length: count }, (_, i) => expect.objectContaining(proposal(i)))),
      );
    };

    if (scenario === 'history') {
      await persistFailures(0);
    }

    await page.addInitScript(
      ({ id, viewer }) => {
        if (window !== window.top) {
          return;
        }

        sessionStorage.setItem(JSON.stringify(['ide.chat.draft', viewer, id]), 'QA draft');

        const original = window.fetch.bind(window);

        window.fetch = (input, init) => {
          if (new URL(input instanceof Request ? input.url : String(input), location.href).pathname !== '/api/chat') {
            return original(input, init);
          }

          return Promise.resolve(
            new Response(
              new ReadableStream({
                start(controller) {
                  const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
                  signal?.addEventListener(
                    'abort',
                    () => {
                      controller.error(new DOMException('Stopped', 'AbortError'));
                      window.dispatchEvent(new Event('qa-aborted'));
                    },
                    { once: true },
                  );

                  const frame = (type: string, value: unknown) =>
                    controller.enqueue(new TextEncoder().encode(type + ':' + JSON.stringify(value) + '\n'));
                  frame('f', { messageId: crypto.randomUUID() });
                  frame('2', [
                    {
                      type: 'progress',
                      label: 'response',
                      status: 'in-progress',
                      order: 1,
                      message: 'Generating Response',
                    },
                  ]);
                  window.addEventListener('qa-text', () => frame('0', 'QA response'), { once: true });
                  window.addEventListener(
                    'qa-invalid',
                    () =>
                      frame(
                        '0',
                        '\n\n<boltArtifact id="broken" title="QA"><boltAction type="file" filePath="src/QA.ts">export const broken = ;\n</boltAction></boltArtifact>',
                      ),
                    { once: true },
                  );

                  const delta = (event: Event) => frame('0', (event as CustomEvent<string>).detail);
                  window.addEventListener('qa-delta', delta);
                  window.addEventListener('qa-finish', () => window.removeEventListener('qa-delta', delta), {
                    once: true,
                  });

                  let artifactOpen = false;
                  window.addEventListener(
                    'qa-file',
                    () => {
                      frame(
                        '0',
                        '\n\n<boltArtifact id="proof" title="QA"><boltAction type="file" filePath="index.html"><main>QA</main>\n</boltAction>',
                      );
                      artifactOpen = true;
                    },
                    { once: true },
                  );
                  window.addEventListener(
                    'qa-finish',
                    () => {
                      if (artifactOpen) {
                        frame('0', '</boltArtifact>');
                      }

                      frame('d', { finishReason: 'stop', usage: { promptTokens: 0, completionTokens: 0 } });
                      controller.close();
                    },
                    { once: true },
                  );
                },
              }),
              { headers: { 'x-vercel-ai-data-stream': 'v1' } },
            ),
          );
        };
      },
      { id: project.id, viewer: user.id },
    );

    const log = page.getByRole('log');
    const queue = log.getByTestId('agent-change-status');

    const summary = queue.getByRole('button', {
      name: fr ? 'Diagnostic avancé' : 'Advanced diagnostics',
      exact: true,
    });

    const panel = page.getByTestId('agent-advanced-panel');
    const cards = panel.locator('article');
    const box = page.locator('.bolt-project-chatbox textarea');

    const draftLabel = fr ? 'Brouillon local' : 'Local draft';
    const draftButton = page.locator('button').filter({ hasText: fr ? /^Brouillon local$/ : /^Local draft$/ });

    const expectCompactStatus = async () => {
      await expect(panel).toHaveCount(0);
      await expect(page.getByRole('button', { name: draftLabel, exact: true })).toBeVisible({ timeout: 20000 });
      await expect(log.locator('.bolt-project-agent-patch-review, .bolt-project-agent-patch-card')).toHaveCount(0);
      await expect(log).not.toContainText('Missing import');
    };

    const inspect = async () => {
      await summary.click();
      await page.screenshot({ path: info.outputPath('inspect.png') });
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(log).toBeVisible();
      await expect(box).toBeInViewport();
      await expect(panel).toBeVisible();
      expect(await panel.evaluate((node) => node.closest('[role="log"]') === null)).toBe(true);
      await expect(panel.locator('.bolt-project-agent-patch-review-list')).toBeVisible();
      await expect(panel.locator('summary [role="status"]')).toContainText(String(count));
      await expect(cards).toHaveCount(count);
    };

    const measure = async (stage: string) => {
      // Settle the transcript follow-scroll animation before sampling position.
      await page.waitForTimeout(300);
      await expect(draftButton).toBeVisible({ timeout: 20000 });

      const values = await queue.evaluate((el) => {
        const q = (sel: string) => document.querySelector(sel);
        const rect = (x: Element | null) => x?.getBoundingClientRect();
        const h = (x: Element | null) => Math.round(rect(x)?.height ?? 0);
        const composer = q('.bolt-project-agent-composer');
        const scroll = q('.bolt-project-agent-transcript')!.parentElement!;
        const list = q('.bolt-project-agent-patch-review-list') ?? el;
        const card = list.querySelector('article');

        const draft = [...document.querySelectorAll('button')].find((x) =>
          /Local draft|Brouillon local/.test(x.textContent || ''),
        )!;

        const overlays = [draft, ...document.querySelectorAll('.Toastify__toast')];

        const overlaps = (node: Element | null) =>
          overlays.some((other) => {
            const a = rect(node),
              b = rect(other)!;

            if (!a) {
              return false;
            }

            // A draft scrolled beyond the log's clip edge cannot cover the composer.
            const top = Math.max(a.top, b.top);
            const bottom = Math.min(a.bottom, b.bottom);
            const left = Math.max(a.left, b.left);
            const right = Math.min(a.right, b.right);

            return (
              top < bottom &&
              left < right &&
              other.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2))
            );
          });

        const round = Math.round;

        return {
          queue: h(el),
          summary: h(el.querySelector('button')),
          card: h(card),
          diff: h(card?.querySelector('summary') ?? null),
          list: h(list),
          overflow: list.scrollWidth - list.clientWidth,
          buttons: [
            ...document.querySelectorAll<HTMLButtonElement>(
              '[data-testid=agent-change-status] button, .bolt-project-agent-patch-review button',
            ),
          ].filter((x) => x.disabled && h(x) > 0).length,
          composer: h(composer),
          top: round(rect(composer)!.top),
          gap: round(rect(composer)!.top - rect(scroll)!.bottom),
          padding: getComputedStyle(q('.bolt-project-agent-transcript')!).paddingBottom,
          preview: h(q('[data-testid=agent-open-live-preview], [data-testid=agent-open-preview]')),
          toast: h(q('.Toastify__toast')),
          draft: h(draft),
          previewOverlap: overlaps(q('[data-testid=agent-open-preview]')),
          promptOverlap: overlaps(q('.bolt-project-chatbox textarea')),
          urlOverlap: overlaps(q('.bolt-chat-message-row-user a')),
          scrollTop: round(scroll.scrollTop),
        };
      });
      console.log('METRIC', JSON.stringify({ width, count, stage, ...values }));
      await page.screenshot({ scale: 'css', path: info.outputPath(count + '-' + stage + '.png') });
      expect.soft(values.overflow).toEqual(0);
      expect.soft(values.buttons).toEqual(0);
      expect.soft(values.promptOverlap || values.urlOverlap || values.previewOverlap).toBe(false);

      return values;
    };

    await page.goto('/projects/' + project.id + '/ide?lang=' + language, { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('agent-mode-advanced')).toBeVisible({ timeout: 80000 });
    await expect(draftButton).toBeVisible({ timeout: 20000 });

    if (scenario === 'applied') {
      const count = fr ? 14 : 23;
      await box.fill('QA generate');
      await page.getByRole('button', { name: fr ? 'Envoyer le message' : 'Send message', exact: true }).click();
      await expect(log.locator('.bolt-agent-typing')).toBeVisible({ timeout: 20000 });
      await page.evaluate(() => window.dispatchEvent(new Event('qa-text')));
      await expect(log.getByText('QA response', { exact: true })).toBeVisible();
      await page.evaluate((size) => {
        const files = Array.from(
          { length: size - 1 },
          (_, i) => '<boltAction type="file" filePath="src/data/qa-' + i + '.txt">Data ' + i + '\n</boltAction>',
        ).join('');
        window.dispatchEvent(
          new CustomEvent('qa-delta', {
            detail:
              '\n\n<boltArtifact id="confirmed" title="QA"><boltAction type="file" filePath="index.html"><main>Dashboard</main>\n</boltAction>' +
              files +
              '</boltArtifact>',
          }),
        );
        window.dispatchEvent(new Event('qa-finish'));
      }, count);

      const receipt = panel.locator('.bolt-agent-applied-toast');
      await expect(summary).toBeVisible({ timeout: 40000 });
      await expect(page.locator('.bolt-agent-applied-toast, #agent-auto-applied-files')).toHaveCount(0);
      await summary.click();
      await expect(receipt.locator('strong')).toContainText(count + ' ', { timeout: 45000 });
      await receipt.locator('summary').click();
      await expect(receipt.locator('li')).toHaveCount(count);
      await receipt.locator('li').last().scrollIntoViewIfNeeded();
      await expect(receipt.locator('li').last()).toBeInViewport();
      await expect(box).toBeInViewport();
      await page.screenshot({ path: info.outputPath('files.png') });
      await receipt.getByRole('button', { name: fr ? 'Tout annuler' : 'Undo all' }).click();
      await receipt.getByRole('button', { name: fr ? 'Retour' : 'Cancel', exact: true }).click();
      await expect(receipt.locator('li')).toHaveCount(count);

      if (!fr) {
        await panel.getByRole('button', { name: 'Close', exact: true }).click();
      }

      await page.getByTestId('agent-open-preview').click();
      await expect(page).toHaveURL(/panel=preview/);
      await expect(page.locator('#agent-auto-applied-files, .bolt-agent-applied-notice-host')).toHaveCount(0);

      if (width < 1000) {
        await expect(panel).toBeHidden();
      } else if (fr) {
        await expect(panel).toBeVisible();
      }

      await page.screenshot({ path: info.outputPath('preview.png') });

      return;
    }

    if (scenario === 'new') {
      const send = page.getByRole('button', { name: fr ? 'Envoyer le message' : 'Send message', exact: true });
      const stop = page.getByRole('button', { name: fr ? 'Arrêter la génération' : 'Stop generation', exact: true });
      const emit = (name: string) => page.evaluate((name) => window.dispatchEvent(new Event(name)), name);
      await box.fill('QA invalid');
      await send.click();
      await expect(log.locator('.bolt-agent-typing')).toBeVisible({ timeout: 20000 });
      await emit('qa-text');
      await expect(log.getByText('QA response', { exact: true })).toBeVisible();
      await emit('qa-invalid');
      await emit('qa-finish');
      await expect(stop).toBeHidden({ timeout: 20000 });
      await expect(summary).toBeVisible({ timeout: 15000 });
      await expect(log.getByTestId('agent-attention')).toHaveText(
        fr ? 'Je n’ai pas pu appliquer toutes les modifications.' : 'I couldn’t apply all the changes.',
      );
      await expect(log).not.toContainText('src/QA.ts');
      await expect(log.getByTestId('agent-technical-details')).toHaveCount(0);
      await expect(queue.getByRole('status')).toHaveCount(0);
      await page.screenshot({ path: info.outputPath('failed.png') });
      await summary.click();
      await page.screenshot({ path: info.outputPath('inspect.png') });
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(cards).toHaveCount(1);
      await expect(cards).toContainText('src/QA.ts');
      await expect(cards.locator('.bolt-project-agent-patch-error')).not.toBeEmpty();
      await cards.locator('summary').click();
      await expect(cards.locator('pre')).toContainText('export const broken');
      await cards.locator('pre').scrollIntoViewIfNeeded();
      await expect(cards.locator('pre')).toBeInViewport();
      await page.screenshot({ path: info.outputPath('invalid.png') });
      await page.keyboard.press('Escape');
      await expect(panel).toHaveCount(0);
      await box.fill('QA cancel');
      await send.click();
      await expect(log.locator('.bolt-agent-typing')).toBeVisible();
      await page.evaluate(() =>
        window.addEventListener('qa-aborted', () => (document.documentElement.dataset.qaAborted = 'yes'), {
          once: true,
        }),
      );
      await stop.click();
      await expect(page.locator('html')).toHaveAttribute('data-qa-aborted', 'yes');
      await expect(stop).toBeHidden({ timeout: 15000 });
      await expect(log.locator('.bolt-agent-typing')).toHaveCount(0);
      await expect(page.locator('.bolt-agent-statusline-dock')).toHaveCount(0);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect(summary).toBeVisible({ timeout: 30000 });
      await expect(panel).toHaveCount(0);
      await summary.click();
      await page.screenshot({ path: info.outputPath('reloaded.png') });
      await expect(cards).toHaveCount(1);
      await expect(cards).toContainText('src/QA.ts');

      return;
    }

    await expect(summary).toBeVisible({ timeout: 12000 });
    await expectCompactStatus();
    await box.fill('QA https://example.test/menu');
    await page.getByRole('button', { name: fr ? 'Envoyer le message' : 'Send message', exact: true }).click();

    const typing = log.locator('.bolt-agent-typing');
    await expect(typing).toBeVisible({ timeout: 20000 });
    await page.screenshot({ path: info.outputPath('typing.png') });
    await expect
      .soft(page.locator('.bolt-agent-statusline-dock, [data-testid=project-agent-run-status]'))
      .toHaveCount(0);
    await expect.soft(typing).toHaveText('');
    await expect(typing).toHaveAccessibleName(fr ? 'L’agent répond…' : 'The agent is responding…');

    if (width < 1000) {
      await expect(page.getByTestId('mobile-header-title-search')).not.toContainText(/L’IA travaille|AI is working/);
    }

    const top = async () => (await box.boundingBox())!.y;
    const before = await top();
    await page.evaluate(() => window.dispatchEvent(new Event('qa-text')));
    await expect(log.getByText('QA response', { exact: true })).toBeVisible({ timeout: 20000 });
    await expect(typing).toHaveCount(0);
    expect(Math.abs((await top()) - before)).toBeLessThan(2);
    await page.screenshot({ path: info.outputPath('streaming.png') });
    await expect(summary).toBeVisible({ timeout: 12000 });
    await expectCompactStatus();

    const closed = await measure('stream');
    await inspect();
    await expect(cards.filter({ hasText: 'Missing import' })).toHaveCount(3);
    await expect(cards.first()).toBeVisible();

    const open = await measure('open');
    await cards.first().locator('summary').click();
    await expect(cards.first().locator('pre')).toBeVisible();
    await measure('diff');
    await page.keyboard.press('Escape');
    await expect(summary).toBeFocused();
    await expect(
      page.getByRole('button', { name: fr ? 'Arrêter la génération' : 'Stop generation', exact: true }),
    ).toBeVisible();
    await box.focus();

    const metrics = await box.evaluate(async (input) => {
      const transcript = document.querySelector('.bolt-project-agent-transcript')!;
      const scroll = transcript.parentElement!;
      const row = transcript.querySelector('.bolt-chat-message-row-assistant')!;
      const y = input.getBoundingClientRect().top;
      const frames = [];

      for (let i = 0; i < 14; i++) {
        const token = 'segment' + i + 'end';
        const start = performance.now();
        window.dispatchEvent(
          new CustomEvent('qa-delta', { detail: ' ' + token + ' ' + (i > 1 ? 'lorem ipsum '.repeat(25) : '') }),
        );

        while (!row.textContent?.includes(token) && performance.now() - start < 3000) {
          await new Promise(requestAnimationFrame);
        }
        await new Promise(requestAnimationFrame);
        frames.push({
          ms: Math.round(performance.now() - start),
          focus: document.activeElement === input,
          dy: input.getBoundingClientRect().top - y,
          copies: (row.textContent?.split(token).length ?? 1) - 1,
          scroll: scroll.scrollTop,
        });
      }

      return frames;
    });
    console.log('DELTA', width, JSON.stringify(metrics));
    expect(metrics.every((m) => m.focus && Math.abs(m.dy) < 2 && m.copies === 1)).toBe(true);
    expect(metrics.every((m, i) => !i || m.scroll >= metrics[i - 1].scroll - 1)).toBe(true);
    await page.screenshot({ path: info.outputPath('long.png') });
    await log.evaluate((el) => el.parentElement!.scrollTo({ top: 0 }));
    await expect.poll(() => log.evaluate((el) => el.parentElement!.scrollTop)).toBeLessThan(2);
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('qa-delta', { detail: ' QAend' })));
    await expect(log).toContainText('QAend');
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    expect(await log.evaluate((el) => el.parentElement!.scrollTop)).toBeLessThan(2);
    await expectCompactStatus();
    await page.evaluate(() => window.dispatchEvent(new Event('qa-finish')));
    await expect(
      page.getByRole('button', { name: fr ? 'Arrêter la génération' : 'Stop generation', exact: true }),
    ).toBeHidden({ timeout: 15000 });
    await measure('terminal');

    if (width > 1000) {
      return;
    }

    count = 40;
    await persistFailures(3);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(summary).toBeVisible({ timeout: 80000 });
    await expectCompactStatus();

    const restored = await measure('restored');
    expect(restored.queue).toBeLessThanOrEqual(64);
    await inspect();
    await expect(cards.locator('.bolt-project-agent-patch-error')).toHaveCount(40);

    const forty = await measure('forty');
    expect.soft(forty.top).toEqual(restored.top);
    await cards.last().locator('summary').click();
    await expect(cards.last().locator('pre')).toBeVisible();
    await cards.last().locator('pre').scrollIntoViewIfNeeded();
    await expect(cards.last().locator('pre')).toBeInViewport();
    await measure('last');
    await panel.getByRole('button', { name: fr ? 'Fermer' : 'Close', exact: true }).click();
    await expectCompactStatus();

    /*
     * Introduce the preview only after restoring the 40 failed writes. Replaying a
     * file action during hydration could otherwise produce a separate 41st entry.
     */
    await box.fill('QA preview');
    await page.getByRole('button', { name: fr ? 'Envoyer le message' : 'Send message', exact: true }).click();
    await expect(typing).toBeVisible({ timeout: 20000 });
    await page.evaluate(() => window.dispatchEvent(new Event('qa-text')));
    await expect(log.locator('.bolt-chat-message-row-assistant').filter({ hasText: 'QA response' })).toHaveCount(2, {
      timeout: 20000,
    });
    await page.evaluate(() => window.dispatchEvent(new Event('qa-file')));

    // A deferred file is still pending while the artifact is open. It cannot signal a completed write.
    const activity = log.getByTestId('project-activity').last();
    await expect(activity).toHaveAttribute('data-phase', 'preparing', { timeout: 15000 });
    await expect(activity).toHaveText(fr ? 'Préparation du projet…' : 'Preparing your project…');
    await expect(log.locator('.bolt-action-row[data-status="pending"]')).toHaveCount(1);
    await inspect();
    await page.keyboard.press('Escape');
    await expectCompactStatus();
    await measure('file');
    await page.evaluate(() => window.dispatchEvent(new Event('qa-finish')));
    await expect(
      page.getByRole('button', { name: fr ? 'Arrêter la génération' : 'Stop generation', exact: true }),
    ).toBeHidden({ timeout: 15000 });
    await expect(page.getByTestId('agent-open-preview')).toBeVisible({ timeout: 15000 });
    await measure('preview');
    await expect(page.locator('.bolt-project-agent-composer .bolt-project-agent-action-card')).toHaveCount(0);
    await box.focus();
    await page.setViewportSize({ width, height: height - 280 });
    await expect(box).toBeInViewport({ ratio: 1 });
    await measure('keyboard');
    await page.setViewportSize({ width, height });
    await box.blur();
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));
    await expect(page.locator('.Toastify__toast').first()).toBeVisible();
    await page.waitForTimeout(800);

    const alert = await measure('alert');
    expect(alert.toast).toBeGreaterThan(0);
    await page.getByTestId('agent-open-preview').click();
    await expect(page).toHaveURL(/panel=preview/);
    await expect(box).toBeHidden();
    await page.screenshot({ scale: 'css', path: info.outputPath('preview-panel.png') });
    expect.soft(alert.preview).toBeGreaterThanOrEqual(44);
    expect.soft(closed.draft).toBeGreaterThanOrEqual(44);
    expect.soft(closed.queue).toBeLessThanOrEqual(64);
    expect.soft(closed.summary).toBeGreaterThanOrEqual(44);
    expect.soft(open.diff).toBeGreaterThanOrEqual(44);
    expect.soft(open.top).toEqual(closed.top);
  });
}
