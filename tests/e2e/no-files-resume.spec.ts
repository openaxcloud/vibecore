import { expect, test } from '@playwright/test';

for (const [language, width] of [
  ['fr', 390],
  ['en', 1440],
] as const) {
  test(`no files returns the entire idea to the composer without a second send (${language})`, async ({
    page,
    baseURL,
  }) => {
    const french = language === 'fr';

    const idea = french
      ? 'Crée un portfolio de photographe avec un formulaire qui envoie vraiment les messages, une galerie de portraits et une page de contact. Conserve les horaires.'
      : 'Build a photography portfolio with a working contact form, a portrait gallery and a contact page with accessible controls. Keep the opening hours.';
    await page.setViewportSize({ width, height: 844 });

    const api = process.env.SAAS_API_URL ?? 'http://127.0.0.1:3001';

    const response = await page.request.post(api + '/auth/register', {
      data: { email: `no-files-${crypto.randomUUID()}@local.test`, password: 'Synthetic123!', name: 'No files QA' },
    });
    expect(response.ok()).toBe(true);

    const { token } = await response.json();
    await page.context().addCookies([
      { name: 'vc_session', value: token, url: baseURL!, httpOnly: true },
      { name: 'vibecore-lang', value: language, url: baseURL! },
    ]);
    await page.route('**/api/models**', (r) => r.fulfill({ json: { modelList: [], providers: [] } }));
    await page.route('**/api/runtime/**', (r) => r.fulfill({ status: 503, json: { error: 'Unavailable' } }));

    let sends = 0;
    await page.route('**/api/chat', (route) => {
      sends++;

      const terminal = {
        type: 'streamTerminal',
        status: 'incomplete',
        reason: 'no-files',
        finishReason: 'stop',
        fileActions: 0,
        openArtifacts: 0,
        openActions: 0,
        segments: 1,
      };

      return route.fulfill({
        headers: { 'content-type': 'text/plain', 'x-vercel-ai-data-stream': 'v1' },
        body: '0:"Portfolio ready"\n8:' + JSON.stringify([terminal]) + '\nd:{"finishReason":"stop"}\n',
      });
    });
    await page.goto('/?lang=' + language, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('input-app-description').fill(idea);
    await page.getByTestId('button-build-now').click();
    await page.getByTestId('build-option-full-app').click();
    await expect(page.getByTestId('agent-stream-terminal').filter({ visible: true })).toContainText(
      french ? 'Aucun fichier' : 'No app files',
      { timeout: 15000 },
    );
    await expect(page.getByText('Portfolio ready', { exact: true })).toBeHidden();

    if (width === 1440) {
      await expect(page.getByTestId('preview-landing')).toContainText('No app to preview yet');
    }

    const buttons = page.locator('.bolt-project-agent-suggestions button:visible');
    await expect(buttons).toHaveCount(1);
    await expect(buttons).toHaveText(french ? 'Modifier la demande' : 'Edit request');
    await buttons.click();

    const composer = page.locator('.bolt-project-chatbox textarea:visible');
    await expect(composer).toHaveValue(idea);
    await expect(composer).toBeFocused();
    expect(sends).toBe(1);
  });
}
