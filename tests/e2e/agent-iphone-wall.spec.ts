import { expect, test } from '@playwright/test';
import { prepareWallDraft } from './helpers/agent-wall-draft';

const api = process.env.SAAS_API_URL ?? 'http://127.0.0.1:3001';

for (const [width, height, language] of [
  [390, 844, 'fr'],
  [320, 700, 'en'],
  [390, 844, 'en'],
  [320, 700, 'fr'],
  [1280, 860, 'en'],
] as const) {
  test(`agent wall ${width} ${language}`, async ({ page, request, baseURL }, info) => {
    test.setTimeout(90000);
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

    const recovery = await prepareWallDraft(page, project.id, user.id, 'Draft QA');
    await page.addInitScript(
      ({ texts, title }) => {
        const original = window.fetch.bind(window);

        window.fetch = (input, init) => {
          const path = new URL(input instanceof Request ? input.url : String(input), location.href).pathname;

          if (path !== '/api/chat') {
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
                  frame('8', [
                    { type: 'agentLaneStream', kind: 'start', roleId: 'architect', title },
                    {
                      type: 'agentLaneStream',
                      kind: 'done',
                      roleId: 'architect',
                      status: 'complete',
                      summary: 'QA summary',
                      outputState: 'report',
                      emittedFiles: ['a.ts', 'b.ts', 'c.ts'],
                    },
                  ]);
                  window.addEventListener(
                    'qa-consensus',
                    () => {
                      frame('8', [
                        {
                          type: 'agentExecution',
                          runId: 'qa',
                          status: 'partial',
                          results: [
                            {
                              roleId: 'architect',
                              status: 'complete',
                              summary: 'QA summary',
                              outputState: 'report',
                              emittedFiles: ['a.ts', 'b.ts', 'c.ts'],
                            },
                          ],
                          consensus: {
                            algorithm: 'QUORUM',
                            outcome: 'PARTIAL',
                            agreementScore: 0.5,
                            threshold: 0.75,
                            rounds: 1,
                            durationMs: 10,
                            claimVotes: [],
                            conflicts: [],
                          },
                        },
                      ]);
                    },
                    { once: true },
                  );
                  init?.signal?.addEventListener(
                    'abort',
                    () => controller.error(new DOMException('Stopped', 'AbortError')),
                    { once: true },
                  );
                },
              }),
              { headers: { 'x-vercel-ai-data-stream': 'v1' } },
            ),
          );
        };
      },
      { texts: recovery.texts, title: 'Architect' },
    );
    await page.goto('/projects/' + project.id + '/ide?lang=' + language, { waitUntil: 'domcontentloaded' });

    const box = page.locator('.bolt-project-chatbox textarea');
    await expect(page.getByTestId('agent-mode-advanced')).toBeVisible({ timeout: 30000 });

    if (width < 768) {
      await page.getByTestId('mobile-bottom-navigation').getByTestId('tab-agent').click();
    }

    await box.fill('QA prompt');
    await page.locator('.bolt-composer-send-button-toolbar').click();

    const log = page.getByRole('log');
    await expect(log.getByText('QA response', { exact: true })).toBeVisible({ timeout: 15000 });

    const details = log.getByTestId('agent-technical-details');
    await expect(details).not.toHaveAttribute('open', '');
    await page.screenshot({ path: info.outputPath('compact.png') });
    await details.locator('summary').first().click({ timeout: 8000 });
    await page.screenshot({ path: info.outputPath('wall.png') });

    const draft = page.getByRole('button', { name: fr ? 'Brouillon local' : 'Local draft' });
    await expect(draft).toBeVisible();
    expect.soft(await draft.evaluate((el) => getComputedStyle(el).position)).not.toBe('fixed');
    await expect.soft(log.getByText(fr ? 'Rapport reçu' : 'Report received', { exact: true })).toHaveCount(1);

    const stop = page.getByRole('button', { name: fr ? 'Arrêter la génération' : 'Stop generation', exact: true });
    await expect(stop).toHaveCount(1);

    if (width < 768) {
      await expect(stop.getByText('Agent', { exact: true })).toBeVisible();

      const run = page.getByTestId('mobile-bottom-navigation').getByTestId('button-play-stop');
      await expect(run).toBeVisible();
      await expect(run).not.toHaveAccessibleName(fr ? 'Arrêter la génération' : 'Stop generation');
      await expect
        .poll(() =>
          run.evaluate(
            (button) =>
              button instanceof HTMLElement && !!button.title && button.title === button.getAttribute('aria-label'),
          ),
        )
        .toBe(true);
    }

    await expect(page.locator('.bolt-project-agent-stop-button')).toHaveCount(0);
    await expect(log.getByTestId('agent-lane-architect')).toContainText(fr ? 'Architecte' : 'Architect');
    await page.evaluate(() => window.dispatchEvent(new Event('qa-consensus')));
    await expect(details.locator('summary').first()).toContainText(fr ? 'Partiel' : 'Partial');
    await expect(details).toHaveAttribute('open', '');
    await expect(log.getByTestId('agent-lane-output')).toHaveCount(1);
    await page.screenshot({ path: info.outputPath('partial.png') });
    await draft.click();

    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('textbox')).toHaveValue('Draft QA');
    await dialog.getByRole('button', { name: fr ? 'Fermer' : 'Close', exact: true }).click();
    await box.focus();
    await page.setViewportSize({ width, height: height - 280 });
    await expect(box).toBeInViewport({ ratio: 1 });
    await expect(stop).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: info.outputPath('keyboard.png') });
    await box.press('Enter');
    await expect(stop).toBeVisible();
    await stop.click();
    await expect(stop).toBeHidden();
    await page.setViewportSize({ width, height });
    await expect(box).toBeInViewport({ ratio: 1 });
    await expect(log.getByText('QA response', { exact: true })).toHaveCount(1);
    await page.screenshot({ path: info.outputPath('stopped.png') });
    await recovery.verify(1);
  });
}
