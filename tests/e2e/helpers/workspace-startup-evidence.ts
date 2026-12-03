import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import type { Page, Response } from '@playwright/test';

const states = new Set(['pending', 'booting', 'starting', 'running', 'failed', 'stopped', 'stopping', 'error']);

function state(value: unknown) {
  const label = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return states.has(label) ? label : 'unknown';
}

// Observe the test page's existing requests. Never start or poll a workspace from the probe.
export function observeWorkspaceStartup(page: Page, retry: number, apiBaseUrl: string, directory = 'runtime-diagnostics') {
  const file = directory + '/workspace-startup-' + retry + '.json';
  const observation = {
    startedAt: new Date().toISOString(),
    observedAt: '',
    badge: 'unobserved',
    visible: false,
    apiStatus: 0,
    workspace: 'unobserved',
    manager: 'unobserved',
  };
  const statusOrigin = new URL(apiBaseUrl).origin;
  let active = true;
  function record() {
    if (!active) return;
    observation.observedAt = new Date().toISOString();
    writeFileSync(file + '.tmp', JSON.stringify(observation));
    renameSync(file + '.tmp', file);
  }
  mkdirSync(directory, { recursive: true });
  record();

  async function responseSeen(response: Response) {
    const url = new URL(response.url());
    if (response.request().method() !== 'GET' || response.fromServiceWorker() || response.frame() !== page.mainFrame()) return;
    if (url.origin !== statusOrigin && url.origin !== new URL(page.url()).origin) return;
    if (!/\/api\/runtime\/workspaces\/[^/]+\/status$/.test(url.pathname)) return;
    const body = response.ok() ? await response.json().catch(() => null) : null;
    observation.apiStatus = response.status();
    observation.workspace = state(body?.status);
    observation.manager = state(body?.metadata?.managerWorkspace?.status);
    record();
  }
  async function sampleBadge() {
    const badge = page.locator('.bolt-project-statusbar-workspace strong').first();
    observation.visible = await badge.isVisible();
    observation.badge = observation.visible ? state(await badge.textContent({ timeout: 500 })) : 'absent';
    record();
  }
  page.on('response', responseSeen);
  const interval = setInterval(() => void sampleBadge().catch(() => {}), 1000);
  return () => {
    active = false;
    clearInterval(interval);
    page.off('response', responseSeen);
  };
}
