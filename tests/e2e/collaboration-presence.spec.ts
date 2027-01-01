import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect as baseExpect, test, type Locator, type WebSocketRoute } from '@playwright/test';
import JSZip from 'jszip';

const expect = baseExpect.configure({ timeout: 20_000 });

let origin = 'http://127.0.0.1:23340';

test.use({ serviceWorkers: 'block' });

function useCollaborationServers() {
  const children: ChildProcess[] = [];

  test.beforeAll(async ({ baseURL }, info) => {
    test.setTimeout(150_000);

    /*
     * The standalone config owns its two servers. The standard suite needs an
     * isolated SSR process too: page.route cannot intercept the IDE loader's GETs.
     */
    if (baseURL === origin) {
      return;
    }

    const host = '127.0.0.1';
    const port = 23342 + info.workerIndex * 2;
    const apiPort = String(port + 1);
    origin = `http://${host}:${port}`;

    const env = { ...process.env, HOST: host, PORT: String(port), SAAS_API_URL: `http://${host}:${apiPort}` };
    const built = process.env.CI || existsSync('build/server/index.js');

    children.push(
      spawn(process.execPath, ['--import', 'tsx', 'tests/local-collaboration/api.ts'], {
        env: { ...process.env, COLLAB_FIXTURE_PORT: apiPort },
        stdio: 'inherit',
      }),
      built
        ? spawn(resolve('node_modules/.bin/react-router-serve'), ['build/server/index.js'], {
            env: { ...env, NODE_ENV: 'production' },
            stdio: 'inherit',
          })
        : spawn(
            resolve('node_modules/.bin/react-router'),
            ['dev', '--host', host, '--port', String(port), '--strictPort'],
            {
              env,
              stdio: 'inherit',
            },
          ),
    );

    await expect
      .poll(
        async () => {
          if (children.some((child) => child.exitCode !== null)) {
            throw new Error('Collaboration fixture stopped during setup');
          }

          return Promise.all(
            [env.SAAS_API_URL, origin].map(async (url) =>
              fetch(url, { signal: AbortSignal.timeout(5000) }).then(
                (response) => response.ok,
                () => false,
              ),
            ),
          ).then((ready) => ready.every(Boolean));
        },
        { timeout: 120_000 },
      )
      .toBe(true);
  });

  test.afterAll(() => {
    for (const child of children) {
      child.kill();
    }
  });
}

useCollaborationServers();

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

const event = {
  id: 'event-private-a',
  action: 'project.collaborator.add',
  actorUserId: 'caaaaaaaaaaaaaaaaaaaaaaaa',
  createdAt: '2027-01-01T07:31:05Z',
};

for (const lang of ['fr', 'en']) {
  for (const width of [390, 1440]) {
    const mobile = width === 390;
    const fr = lang === 'fr';

    test.describe(lang + ' ' + width, () => {
      test.use({
        locale: lang,
        timezoneId: 'UTC',
        viewport: { width, height: 900 },
        isMobile: mobile,
        hasTouch: mobile,
      });

      test('presence, activity and simulated collaborator addition', async ({ page }, info) => {
        test.setTimeout(180_000);

        const zip = new JSZip();
        zip.file('demo.ts', 'export const a = 1;');

        const base64 = await zip.generateAsync({ type: 'base64' });
        const posts: string[] = [];

        let load: 'error' | 'empty' | 'ready' = 'error';
        let online = false;
        let transport: WebSocketRoute | undefined;
        let opened = false;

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
            transport = socket;
            socket.onMessage(() => {
              opened = true;
            });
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

              if (posts.length === 2) {
                return route.fulfill({ json: {} });
              }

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
                  collaborators: [
                    { ...alice, id: 'a', roleKey: 'member' },
                    ...(posts.length === 3
                      ? [{ id: 'b', userId: 'bob', displayName: 'Bob QA', roleKey: 'viewer' }]
                      : []),
                  ],
                  presence,
                  activity: [
                    event,
                    { ...event, id: 'event-private-b' },
                    { ...event, id: 'event-private-c', actorUserId: undefined, createdAt: '2027-01-01T07:31:45Z' },
                    event,
                  ],
                  comments: [],
                  shareLinks: [],
                  terminalPermissions: {},
                },
              },
            });
          }

          if (path.endsWith('/collaboration-ws')) {
            return online
              ? route.fulfill({ json: { websocketUrl: origin.replace('http:', 'ws:') + '/fixture' } })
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

        await page.goto(`${origin}/projects/demo/ide`, { waitUntil: 'domcontentloaded' });

        if (mobile) {
          await page.getByTestId('button-more').filter({ visible: true }).first().click();
          await page
            .getByRole('button', { name: fr ? /^Partager/ : /^Share/ })
            .first()
            .click();
        } else {
          await page.getByRole('link', { name: fr ? /Ajouter des collaborateurs/ : /Add collaborators/ }).click();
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

        // A roster refresh can remount the badge while Chromium resolves its style.
        let neutral = '';
        await expect
          .poll(async () => {
            neutral = await badge.evaluate((el) => getComputedStyle(el).color);
            return neutral;
          })
          .toMatch(/^rgb/);
        await expect(panel).toContainText(fr ? 'Collaborateur ajouté' : 'Collaborator added');
        await expect(panel).not.toContainText('/ add');

        const viewer = fr ? 'Lecteur' : 'Viewer';
        const roles = panel.locator('[aria-describedby=collaborator-role-help]');
        await expect(roles.locator('option[value=viewer]')).toHaveText(viewer);
        await expect(roles).toHaveAttribute('title', fr ? /Le lecteur / : /Viewer /);
        await expect(panel.locator('#collaborator-role-help')).toContainText(viewer);

        const feed = panel.locator('.bolt-project-collaboration-card').last();
        const details = feed.locator('.bolt-panel-row-detail');
        const unknown = fr ? /Par Participant inconnu.*07:31:05/ : /By Unknown participant.*7:31:05\sAM/;
        await expect(details).toHaveText([unknown, unknown, fr ? /Système.*07:31:45/ : /System.*7:31:45\sAM/]);
        await expect(feed).not.toContainText(event.actorUserId);
        await expect(feed).not.toContainText('event-private-');
        await details.last().scrollIntoViewIfNeeded();
        await unobscured(details.last());
        expect(await feed.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
        await badge.scrollIntoViewIfNeeded();
        await unobscured(badge);
        await expect(card.locator('.bolt-project-collaboration-header p')).toBeInViewport({ ratio: 1 });
        await page.screenshot({ path: info.outputPath('offline.png') });

        await expect(card).toContainText('Alice QA');
        online = true;
        await page.reload({ waitUntil: 'domcontentloaded' });
        await expect.poll(() => opened).toBe(true);

        const socket = transport!;
        await expect(badge).toHaveText(fr ? 'Connexion' : 'Connecting');
        await expect(card).toContainText(fr ? 'ne se synchronise pas' : 'not syncing');
        await expect(card).toContainText('Alice QA');
        await expect(card).not.toContainText(fr ? 'en ligne' : 'online');
        await expect(badge).toHaveCSS('color', neutral);
        await page.screenshot({ path: info.outputPath('open-before-ready.png') });

        socket.send(JSON.stringify({ type: 'collaboration.ready', projectId: 'demo', presence: [], comments: [] }));

        const zero = fr ? '0 utilisateur en ligne' : '0 online users';
        await expect(card).toContainText(zero);
        await expect(card).not.toContainText('Alice QA');
        await expect(badge).toHaveText(fr ? 'En direct' : 'Live');

        const input = panel.locator('input[name=userId]:not([type=hidden])');
        const form = panel.locator('form').filter({ has: page.locator('[aria-describedby=collaborator-role-help]') });
        const add = form.getByRole('button', { name: fr ? 'Ajouter au projet' : 'Add to project' });

        const saved = panel.getByText(fr ? 'Collaborateur ajouté au projet.' : 'Collaborator added to the project.', {
          exact: true,
        });
        await expect(form.locator('#collaborator-identity-help')).toContainText(
          fr
            ? 'L’accès est immédiat. L’envoi d’invitations est indisponible.'
            : 'Access is granted immediately. Invitations are unavailable.',
        );
        await input.fill('bob@example.test');
        await form.getByRole('combobox').selectOption('viewer');
        await add.click();

        const error = panel.getByRole('alert');
        await expect(error).toContainText(fr ? 'Indisponible' : 'Unavailable');
        await expect(input).toHaveValue('bob@example.test');
        await expect(form.getByRole('combobox')).toHaveValue('viewer');
        await expect(saved).toHaveCount(0);
        await unobscured(error);
        await unobscured(add);
        await page.screenshot({ path: info.outputPath('failure.png') });

        await add.click();

        await expect(error).toContainText(fr ? 'Résultat non confirmé' : 'Result unconfirmed');
        await expect(saved).toHaveCount(0);
        await expect(input).toHaveValue('bob@example.test');
        await expect(form.getByRole('combobox')).toHaveValue('viewer');
        await add.click();
        await expect(panel.locator('.bolt-project-collaboration-row').filter({ hasText: 'Bob QA' })).toContainText(
          fr ? 'Lecteur' : 'Viewer',
        );
        await expect(input).toHaveValue('');
        await expect(form.getByRole('combobox')).toHaveValue('member');
        await unobscured(saved);
        await unobscured(add);
        await page.screenshot({ path: info.outputPath('success.png') });
        expect(posts).toHaveLength(3);

        for (const body of posts) {
          expect(body).toContain('bob@example.test');
          expect(body).toContain('viewer');
        }

        // The readback added Bob, but its divergent HTTP presence cannot replace [].
        await expect(card).toContainText(zero);
        await expect(card).not.toContainText('Alice QA');
        await badge.scrollIntoViewIfNeeded();
        await page.screenshot({ path: info.outputPath('zero-after-get.png') });
        socket.send(JSON.stringify({ type: 'presence.join', presence: presence[0] }));
        await expect(card).toContainText(fr ? '1 utilisateur en ligne' : '1 online user');
        await expect(card).toContainText('demo.ts');
        await expect(badge).toHaveCSS('color', /^rgb/);
        await expect(badge).not.toHaveCSS('color', neutral);
        await page.screenshot({ path: info.outputPath('connected-fixture.png') });
        socket.send(JSON.stringify({ type: 'presence.update', presence: { ...presence[0], filePath: 'updated.ts' } }));
        await expect(card).toContainText('updated.ts');
        socket.send(JSON.stringify({ type: 'presence.leave', sessionId: 'a' }));
        await expect(card).toContainText(zero);
        await expect(card).not.toContainText('Alice QA');
        online = false;
        await socket.close();
        await expect(card).toContainText(fr ? 'ne se synchronise pas' : 'not syncing');
        await expect(card).toContainText('Alice QA');
        await expect(card).not.toContainText(fr ? 'en ligne' : 'online');
        await expect(badge).not.toHaveText(fr ? 'En direct' : 'Live');
        await page.screenshot({ path: info.outputPath('disconnected.png') });
      });
    });
  }
}
