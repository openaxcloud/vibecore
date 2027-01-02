import { expect, test } from '@playwright/test';
import { prepareWallDraft } from './helpers/agent-wall-draft';

const api = process.env.SAAS_API_URL ?? 'http://127.0.0.1:3001';

for (const [width, height, language] of [
  [390, 844, 'fr'],
  [320, 700, 'en'],
] as const) {
  test(`patch wall ${width} ${language}`, async ({ page, request, baseURL }, info) => {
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

    let count = 1;

    // WebKit can restore proposals directly from the API on reload.
    const endpoint = api + '/projects/' + project.id + '/agent-patch-proposals';

    const proposal = (i: number) => {
      const relativePath = 'src/pages/checkout/confirmation-' + (i + 1) + '.tsx';
      return {
        id: project.id + ':qa:' + i,
        actionId: String(i),
        artifactId: 'qa',
        messageId: 'prior',
        filePath: '/home/project/' + relativePath,
        relativePath,
        status: 'failed',
        error: fr ? 'Écriture non confirmée.' : 'Write not confirmed.',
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

    await persistFailures(0);

    const recovery = await prepareWallDraft(page, project.id, user.id, 'QA draft');
    await page.addInitScript(
      ({ texts }) => {
        const original = window.fetch.bind(window);

        window.fetch = (input, init) => {
          if (new URL(input instanceof Request ? input.url : String(input), location.href).pathname !== '/api/chat') {
            return original(input, init);
          }

          const body = String(init?.body);
          const sends = JSON.parse(sessionStorage.getItem('wall-sends') ?? '[]');
          sends.push({
            conversation: JSON.parse(body).conversationId,
            leaked: texts.some((text) => body.includes(text)),
          });
          sessionStorage.setItem('wall-sends', JSON.stringify(sends));

          return Promise.resolve(
            new Response(
              new ReadableStream({
                start(controller) {
                  const frame = (type: string, value: unknown) =>
                    controller.enqueue(new TextEncoder().encode(type + ':' + JSON.stringify(value) + '\n'));
                  frame('f', { messageId: crypto.randomUUID() });
                  frame('0', 'QA response');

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
      { texts: recovery.texts },
    );

    const log = page.getByRole('log');
    const queue = log.getByTestId('agent-change-status');

    const summary = queue.getByRole('button', {
      name: fr ? 'Détails des modifications' : 'Change details',
      exact: true,
    });

    const dialog = page.getByRole('dialog', { name: fr ? 'Détails des modifications' : 'Change details' });
    const cards = dialog.locator('article');
    const box = page.locator('.bolt-project-chatbox textarea');

    // The modal hides the transcript from the accessibility tree while we measure its layout.
    const draftLabel = fr ? 'Brouillon local' : 'Local draft';
    const draftButton = page.locator('button').filter({ hasText: fr ? /^Brouillon local$/ : /^Local draft$/ });

    const expectCompactStatus = async (streaming: boolean) => {
      await expect(dialog).toHaveCount(0);
      await expect(page.getByRole('button', { name: draftLabel, exact: true })).toBeVisible({ timeout: 20000 });
      await expect(log.locator('.bolt-project-agent-patch-review, .bolt-project-agent-patch-card')).toHaveCount(0);

      const review = queue.getByRole('status');

      if (streaming) {
        await expect(review).toHaveCount(0);
      } else {
        await expect(review).toBeVisible();
        await expect(review).toHaveText(
          fr ? 'Certaines modifications restent à vérifier.' : 'Some changes need review.',
        );
      }

      await expect(summary).toBeVisible();
    };

    const inspect = async () => {
      // Sample the rendered target at mount, before an entrance animation can settle.
      const [initial] = await Promise.all([
        page.evaluate(
          () =>
            new Promise<{ height: number; scale: string }>((resolve) => {
              const observer = new MutationObserver(() => {
                const diff = document.querySelector('[role="dialog"] .bolt-project-agent-patch-card summary');

                if (diff) {
                  observer.disconnect();
                  resolve({
                    height: diff.getBoundingClientRect().height,
                    scale: getComputedStyle(diff.closest('[role="dialog"]')!).scale,
                  });
                }
              });
              observer.observe(document.body, { childList: true, subtree: true });
            }),
        ),
        summary.click(),
      ]);
      console.log('Initial diff target', width, count, initial);
      expect(initial.height).toBeGreaterThanOrEqual(44);
      await expect(dialog).toBeVisible();
      expect(await dialog.evaluate((node) => node.closest('[role="log"]') === null)).toBe(true);
      await expect(dialog.locator('.bolt-project-agent-patch-review-list')).toBeVisible();
      await expect(dialog.locator('summary [role="status"]')).toContainText(String(count));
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
    await expect(page.getByTestId('agent-mode-advanced')).toBeVisible({ timeout: 30000 });
    await expect(summary).toBeVisible({ timeout: 12000 });
    await expectCompactStatus(false);
    await box.fill('QA https://example.test/menu');
    await page.getByRole('button', { name: fr ? 'Envoyer le message' : 'Send message', exact: true }).click();
    await expect(log.getByText('QA response', { exact: true })).toBeVisible({ timeout: 20000 });
    await expect(summary).toBeVisible({ timeout: 12000 });
    await expectCompactStatus(true);

    const closed = await measure('stream');
    await inspect();
    await expect(cards.first()).toBeVisible();

    const open = await measure('open');
    await cards.first().locator('summary').click();
    await expect(cards.first().locator('pre')).toBeVisible();
    await measure('diff');
    await page.keyboard.press('Escape');
    await expect(summary).toBeFocused();
    await expectCompactStatus(true);
    await page.evaluate(() => window.dispatchEvent(new Event('qa-finish')));
    await expect(
      page.getByRole('button', { name: fr ? 'Arrêter la génération' : 'Stop generation', exact: true }),
    ).toBeHidden({ timeout: 15000 });
    await expectCompactStatus(false);
    await measure('terminal');
    count = 40;
    await persistFailures(1);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(summary).toBeVisible({ timeout: 30000 });
    await expectCompactStatus(false);

    await draftButton.click();

    const recovered = page.getByRole('dialog', { name: draftLabel, exact: true });
    await expect(recovered.getByRole('textbox')).toHaveValue('QA draft');
    await recovered.getByRole('button', { name: fr ? 'Fermer' : 'Close', exact: true }).click();
    await recovery.verify(1);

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
    await dialog.getByRole('button', { name: fr ? 'Fermer' : 'Close', exact: true }).click();
    await expectCompactStatus(false);

    /*
     * Introduce the preview only after restoring the 40 failed writes. Replaying a
     * file action during hydration could otherwise produce a separate 41st entry.
     */
    await box.fill('QA preview');
    await page.getByRole('button', { name: fr ? 'Envoyer le message' : 'Send message', exact: true }).click();
    await expect(log.getByText('QA response', { exact: true })).toHaveCount(2, { timeout: 20000 });
    await page.evaluate(() => window.dispatchEvent(new Event('qa-file')));

    // A deferred file is still pending while the artifact is open. It cannot signal a completed write.
    const activity = log.getByTestId('project-activity').last();
    await expect(activity).toHaveAttribute('data-phase', 'preparing', { timeout: 15000 });
    await expect(activity).toHaveText(fr ? 'Préparation du projet…' : 'Preparing your project…');
    await expect(log.locator('.bolt-action-row[data-status="pending"]')).toHaveCount(1);
    await inspect();
    await page.keyboard.press('Escape');
    await expectCompactStatus(true);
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
    await recovery.verify(2);
  });
}
