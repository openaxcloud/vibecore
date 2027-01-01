/*
 * Run after the local React Router build with node tests/fixtures/shell-close.mjs.
 * Only loader data and the transport are fixtures. Chromium runs the compiled IDE.
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium, expect } from '@playwright/test';
import { createRequestHandler } from 'react-router';

globalThis.fetch = async () => {
  throw Error('Offline fixture');
};

const build = await import('../../build/server/index.js');
const routes = { ...build.routes };

const project = {
  projectId: 'fixture',
  project: { id: 'fixture', name: 'Test project' },
  organization: null,
  workspace: null,
  workspaces: [],
  git: {},
  collaborators: [],
  notifications: [],
  initialIdePanels: {},
};

for (const [id, value] of Object.entries({
  'routes/projects.$projectId.ide': project,
  root: { language: 'en' },
  'routes/api.impersonation': { impersonatedBy: null, email: null },
})) {
  routes[id] = { ...routes[id], module: { ...routes[id].module, loader: () => value } };
}

const handle = createRequestHandler({ ...build, routes }, 'production');
const url = 'http://localhost/projects/fixture/ide?panel=terminal';
const response = await handle(new Request(url), {});
assert.equal(response.status, 200);

const html = await response.text();

function leaf(id, pinned) {
  return {
    type: 'leaf',
    id: 'pane-' + id,
    tabs: [{ id: 'shell-' + id, panel: 'terminal', pinned }],
    activeTabId: 'shell-' + id,
  };
}

async function verify(browser, scenario) {
  const pinned = scenario === 'pinned';
  const shared = scenario === 'shared';
  const first = leaf('main', pinned);

  const paneTree = shared
    ? { type: 'split', direction: 'horizontal', id: 'split', first, second: leaf('other', true) }
    : first;
  const ui = {
    activeWorkspacePanel: 'terminal',
    workspaceTabs: ['editor', 'terminal'],
    activePaneId: 'pane-main',
    paneTree,
  };

  const page = await browser.newPage({
    viewport: { width: 1600, height: 900 },
    serviceWorkers: 'block',
  });

  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  await page.routeWebSocket('**/*', () => {});
  await page.route('**/*', async (route) => {
    const u = new URL(route.request().url());

    if (u.origin !== 'http://localhost') {
      return route.abort();
    }

    if (u.pathname === '/__manifest' || u.pathname === '/api/impersonation.data') {
      const r = await handle(new Request(u.href), {});
      return route.fulfill({ body: await r.text(), contentType: r.headers.get('content-type') });
    }

    if (u.href === url) {
      return route.fulfill({ contentType: 'text/html', body: html });
    }

    const path = 'build/client' + u.pathname;

    if (u.pathname.startsWith('/assets/') && existsSync(path)) {
      return route.fulfill({ path });
    }

    if (u.pathname.endsWith('/ide-state')) {
      return route.fulfill({ json: { ideState: { state: { ui }, version: 1 } } });
    }

    return route.fulfill({ json: {} });
  });
  await page.addInitScript(() => {
    window.marks = [];
    window.__vibecoreStartupMark = (phase) => window.marks.push(phase);
  });
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(
    () =>
      window.marks.includes('chat-module-resolved') &&
      window.marks.includes('layout-restored') &&
      window.marks.includes('session-indicator-resolved'),
    undefined,
    { timeout: 60000 },
  );

  const pane = page.locator('[data-pane-id="pane-main"].bolt-project-pane-leaf');
  const tab = pane.getByTestId('tab-shell-main');
  const close = pane.locator('.bolt-project-terminal-direct-panel [data-terminal-control="close-toolbar"]');

  const read = () =>
    page.evaluate(() => {
      const { workspaceTabs, activeWorkspacePanel, paneTree, activePaneId } = JSON.parse(
        localStorage.getItem('vibecore.projectIdeMemory:fixture'),
      ).ui;
      return { workspaceTabs, activeWorkspacePanel, paneTree, activePaneId, url: location.href };
    });
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  await expect(close).toBeVisible();

  const before = await read();
  assert.equal(before.url, url);
  assert.equal(before.activeWorkspacePanel, 'terminal');
  assert.deepEqual(before.workspaceTabs, ['editor', 'terminal']);
  assert.equal(
    (shared ? before.paneTree.first : before.paneTree).tabs.find((t) => t.id === 'shell-main').pinned,
    pinned,
  );
  await close.focus();
  await expect(close).toBeFocused();
  await page.keyboard.press('Enter');

  // Let the keyboard focus callback run and the router commit before comparing snapshots.
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  );

  if (!pinned) {
    await expect(page).toHaveURL(/panel=editor/);
  }

  const after = await read();

  if (pinned) {
    assert.deepEqual(after, before);
    await expect(close).toBeFocused();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
  } else {
    await expect(tab).toHaveCount(0);
    assert.equal(after.activePaneId, 'pane-main');
    assert.equal(after.activeWorkspacePanel, 'editor');
    assert.deepEqual(after.workspaceTabs, shared ? ['editor', 'terminal'] : ['editor']);

    if (shared) {
      assert.deepEqual(after.paneTree.second, before.paneTree.second);
      await expect(page.getByTestId('tab-shell-other')).toHaveAttribute('aria-selected', 'true');
    }

    await expect(pane.locator('[role="tab"][data-panel="editor"][aria-selected="true"]')).toBeFocused();
  }

  assert.deepEqual(errors, []);
  await page.close();
}

const scenarios = ['pinned', 'normal', 'shared'];
const scenarioName = process.argv[2];

if (scenarioName !== undefined) {
  assert.ok(scenarios.includes(scenarioName), 'Unknown Shell close scenario');
}

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });

// Allow Chromium to shut down before the outer Playwright process deadline.
const deadline = scenarioName ? setTimeout(() => void browser.close(), 100_000) : undefined;

let failed = false;

try {
  for (const scenario of scenarioName ? [scenarioName] : scenarios) {
    try {
      await verify(browser, scenario);
      console.log('PASS', scenario);
    } catch (error) {
      console.error('FAIL', scenario, error);
      failed = true;
    }
  }
} finally {
  clearTimeout(deadline);
  await browser.close();
}

// The server bundle keeps background timers alive.
process.exit(failed ? 1 : 0);
