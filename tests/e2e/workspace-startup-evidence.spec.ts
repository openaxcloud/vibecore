import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { observeWorkspaceStartup } from './helpers/workspace-startup-evidence';

test('startup evidence follows the displayed workspace and tolerates an unavailable artifact', async ({
  page,
}, info) => {
  const origin = 'http://fixture.test';
  const displayed = 'fixture-displayed';
  const other = 'fixture-other';
  await page.route(origin + '/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') {
      await route.fulfill({
        contentType: 'text/html',
        body: '<button class="bolt-project-statusbar-workspace"><strong>Starting</strong></button>',
      });
    } else {
      const id = path.split('/')[4];
      const status = id === displayed ? 'RUNNING' : 'FAILED';
      await route.fulfill({
        json: { id, status, metadata: { managerWorkspace: { id, status }, marker: 'private-marker' } },
      });
    }
  });
  await page.goto(origin);
  const blocked = info.outputPath('regular-file');
  await writeFile(blocked, 'fixture');
  const stopBlocked = observeWorkspaceStartup(page, 0, origin, blocked);
  const stop = observeWorkspaceStartup(page, 0, origin, info.outputDir);
  const receipt = () => readFile(info.outputPath('workspace-startup-0.json'), 'utf8');
  try {
    for (const id of [displayed, other]) {
      await page.evaluate(async (id) => {
        await (await fetch('/api/runtime/workspaces/' + id + '/status')).json();
      }, id);
    }
    await expect
      .poll(async () => (await readFile(info.outputPath('workspace-startup-0.json')).catch(() => null)) !== null)
      .toBe(true);
    await expect.poll(async () => JSON.parse(await receipt()).workspace).toBe('unknown');
    await page.locator('button').evaluate((button, id) => button.setAttribute('data-workspace-id', id), displayed);
    await expect
      .poll(async () => {
        const { badge, workspace, manager } = JSON.parse(await receipt());
        return [badge, workspace, manager];
      })
      .toEqual(['starting', 'running', 'running']);
    expect(await receipt()).not.toMatch(/fixture-displayed|fixture-other|private-marker/);
    await page.locator('button').evaluate((button) => button.removeAttribute('data-workspace-id'));
    await expect.poll(async () => JSON.parse(await receipt()).apiStatus).toBe(0);
    expect(await readFile(blocked, 'utf8')).toBe('fixture');
  } finally {
    stop();
    stopBlocked();
  }
});
