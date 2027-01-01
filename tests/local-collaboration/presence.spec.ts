import { expect, test, type Locator } from '@playwright/test';
import JSZip from 'jszip';

const alice = { userId: 'alice', displayName: 'Alice QA' };
const presence = [{ ...alice, sessionId: 'a', filePath: 'demo.ts', mode: 'editing', status: 'online' }];

async function unobscured(element: Locator) {
  await expect(element).toBeInViewport({ ratio: 0.99 });
  await expect
    .poll(() =>
      element.evaluate((node) => {
        const rect = node.getBoundingClientRect();
        return node.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
      }),
    )
    .toBe(true);
}

for (const lang of ['fr', 'en']) {
  for (const width of [390, 1440]) {
    const mobile = width === 390;
    const fr = lang === 'fr';

    test.describe(lang + ' ' + width, () => {
      test.use({ locale: lang, viewport: { width, height: 900 }, isMobile: mobile, hasTouch: mobile });

      test('presence, activity and simulated invitation feedback', async ({ page, baseURL }, info) => {
        const origin = 'http://127.0.0.1:23340';
        expect(baseURL).toBe(origin);

        const zip = new JSZip();
        zip.file('demo.ts', 'export const a = 1;');

        const base64 = await zip.generateAsync({ type: 'base64' });
        const posts: string[] = [];

        let load: 'error' | 'empty' | 'ready' = 'error';
        let online = false;

        await page.context().addCookies([
          { name: 'vc_session', value: 'fiction', url: origin },
          { name: 'vibecore-lang', value: lang, url: origin },
        ]);
        await page.addInitScript(() => {
          if (window === window.top) {
            localStorage.setItem(
              'ecode:user-area-tour:v1',
              JSON.stringify({ version: 1, status: 'dismissed', step: 0 }),
            );
          }
        });
        await page.routeWebSocket('**/*', (socket) => {
          if (socket.url().endsWith('/fixture')) {
            socket.send(JSON.stringify({ type: 'collaboration.ready', projectId: 'demo', presence, comments: [] }));
          }
        });
        await page.route('**/*', async (route) => {
          const request = route.request();
          const url = new URL(request.url());
          const path = url.pathname;

          if (url.origin !== origin) {
            return route.abort();
          }

          if (path.endsWith('/ide-panel/collaborators')) {
            if (request.method() === 'POST') {
              posts.push(request.postData() ?? '');
              return posts.length === 1
                ? route.fulfill({
                    status: 503,
                    json: { ok: false, error: fr ? 'Indisponible (simulation)' : 'Unavailable (simulation)' },
                  })
                : route.fulfill({ json: { ok: true } });
            }

            if (load === 'error') {
              return route.fulfill({ status: 503, json: { error: 'Fixture 503' } });
            }

            if (load === 'empty') {
              return route.fulfill({
                json: { panel: 'collaborators', status: 'ok', data: { collaborators: [], presence: [], activity: [] } },
              });
            }

            return route.fulfill({
              json: {
                panel: 'collaborators',
                status: 'ok',
                data: {
                  collaborators: [{ ...alice, id: 'a', roleKey: posts.length === 2 ? 'admin' : 'member' }],
                  presence,
                  activity: [{ action: 'project.collaborator.add', actorUserId: 'alice' }],
                  comments: [],
                  shareLinks: [],
                  terminalPermissions: {},
                },
              },
            });
          }

          if (path.endsWith('/collaboration-ws')) {
            return online
              ? route.fulfill({ json: { websocketUrl: 'ws://127.0.0.1:23340/fixture' } })
              : route.fulfill({ status: 503, json: {} });
          }

          if (path.endsWith('/export/zip')) {
            return route.fulfill({ json: { archive: { base64 } } });
          }

          if (request.method() !== 'GET' || (path.startsWith('/api/') && !path.endsWith('.data'))) {
            return route.fulfill({
              json: { panel: path.split('/').pop(), status: 'ok', data: {}, ideState: { version: 1, state: {} } },
            });
          }

          return route.continue();
        });

        await page.goto('/projects/demo/ide', { waitUntil: 'domcontentloaded' });

        if (mobile) {
          await page.getByTestId('button-more').filter({ visible: true }).first().click();
          await page
            .getByRole('button', { name: fr ? /^Partager/ : /^Share/ })
            .first()
            .click();
        } else {
          await page.getByRole('link', { name: fr ? /Inviter des collaborateurs/ : /Invite collaborators/ }).click();
        }

        const panel = page.locator('[data-panel="collaborators"][role=region]:visible').first();
        const loadError = panel.getByRole('alert');
        await expect(loadError).toContainText('503');
        load = 'empty';
        await loadError.getByRole('button', { name: fr ? 'Réessayer' : 'Retry' }).click();
        await expect(panel).toContainText(fr ? 'Aucune donnée de présence antérieure.' : 'No previous presence data.');
        await expect(panel).toContainText(fr ? 'Aucun collaborateur du projet.' : 'No project collaborators.');
        await expect(page.getByText(fr ? 'Lien du projet copié' : 'Project link copied', { exact: true })).toBeHidden();
        await page.screenshot({ path: info.outputPath('empty.png') });
        load = 'ready';
        await page.reload({ waitUntil: 'domcontentloaded' });

        const card = panel.locator('.bolt-project-collaboration-card').first();
        const badge = card.locator('.bolt-project-collaboration-live');
        await expect(badge).toHaveText(fr ? 'Hors ligne' : 'Offline');
        await expect(card).toContainText(fr ? 'ne se synchronise pas' : 'not syncing');
        await expect(card).not.toContainText(fr ? 'en ligne' : 'online');

        const neutral = await badge.evaluate((el) => getComputedStyle(el).color);
        await expect(panel).toContainText(fr ? 'Collaborateur ajouté' : 'Collaborator added');
        await expect(panel).not.toContainText('/ add');
        await unobscured(badge);
        await expect(card.locator('.bolt-project-collaboration-header p')).toBeInViewport({ ratio: 1 });
        await page.screenshot({ path: info.outputPath('offline.png') });

        const input = panel.locator('input[name=userId]:not([type=hidden])');
        const form = panel.locator('form').filter({ has: page.locator('[aria-describedby=collaborator-role-help]') });
        const invite = form.getByRole('button');
        await input.fill('bob@example.test');
        await form.getByRole('combobox').selectOption('viewer');
        await invite.click();

        const error = panel.getByRole('alert');
        await expect(error).toContainText(fr ? 'Indisponible' : 'Unavailable');
        await expect(input).toHaveValue('bob@example.test');
        await unobscured(error);
        await unobscured(invite);
        await page.screenshot({ path: info.outputPath('failure.png') });

        await invite.click();

        const saved = panel.getByText(fr ? 'Modifications enregistrées.' : 'Changes saved.', { exact: true });
        await expect(panel.locator('.bolt-project-collaboration-row').first()).toContainText(
          fr ? 'Administrateur' : 'Administrator',
        );
        await unobscured(saved);
        await unobscured(invite);
        await page.screenshot({ path: info.outputPath('success.png') });
        expect(posts).toHaveLength(2);

        for (const body of posts) {
          expect(body).toContain('bob@example.test');
          expect(body).toContain('viewer');
        }

        online = true;
        await page.reload({ waitUntil: 'domcontentloaded' });
        await expect(card).toContainText(fr ? '1 utilisateur en ligne' : '1 online user');
        await expect(card).toContainText('demo.ts');
        expect(await badge.evaluate((el) => getComputedStyle(el).color)).not.toBe(neutral);
        await page.screenshot({ path: info.outputPath('connected-fixture.png') });
      });
    });
  }
}
