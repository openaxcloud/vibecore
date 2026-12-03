import { mkdir, rename, writeFile } from 'node:fs/promises';
import type { Page, Response } from '@playwright/test';

const states = new Set(['pending', 'booting', 'starting', 'running', 'failed', 'stopped', 'stopping', 'error']);
function state(value: unknown) {
  const label = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return states.has(label) ? label : 'unknown';
}

export function observeWorkspaceStartup(
  page: Page,
  retry: number,
  apiBaseUrl: string,
  directory = 'runtime-diagnostics',
) {
  const file = directory + '/workspace-startup-' + retry + '.json';
  const startedAt = new Date().toISOString();
  const unknown = { apiStatus: 0, workspace: 'unknown', manager: 'unknown' };
  const replies = new Map<string, typeof unknown>();
  let active = true;
  let sampling = false;

  async function remember(response: Response) {
    const url = new URL(response.url());
    const match = /^\/api\/runtime\/workspaces\/([^/]+)\/status$/.exec(url.pathname);
    if (!match || (url.origin !== new URL(apiBaseUrl).origin && url.origin !== new URL(page.url()).origin)) return;
    if (response.request().method() !== 'GET' || response.fromServiceWorker() || response.frame() !== page.mainFrame())
      return;

    const id = decodeURIComponent(match[1]);
    const result = { ...unknown, apiStatus: response.status() };
    replies.delete(id);
    replies.set(id, result);
    if (replies.size > 8) replies.delete(replies.keys().next().value!);
    if (!response.ok()) return;
    const body = await response.json();
    if (body?.id !== id) return;
    result.workspace = state(body.status);
    if (body.metadata?.managerWorkspace?.id === id) result.manager = state(body.metadata.managerWorkspace.status);
  }
  const onResponse = (response: Response) => void remember(response).catch(() => {});
  async function sample() {
    if (sampling || !active) return;
    sampling = true;
    try {
      const badges = page.locator('.bolt-project-statusbar-workspace:visible');
      const badge = await badges.evaluateAll((nodes) =>
        nodes.length === 1
          ? {
              id: nodes[0].getAttribute('data-workspace-id'),
              label: nodes[0].querySelector('strong')?.textContent,
            }
          : null,
      );
      const observation = {
        startedAt,
        observedAt: new Date().toISOString(),
        visible: !!badge,
        badge: state(badge?.label),
        ...(badge?.id ? (replies.get(badge.id) ?? unknown) : unknown),
      };
      if (!active) return;
      await mkdir(directory, { recursive: true });
      await writeFile(file + '.tmp', JSON.stringify(observation));
      await rename(file + '.tmp', file);
    } catch {
      // Diagnostics are best effort, including during navigation and when storage is unavailable.
    } finally {
      sampling = false;
    }
  }
  page.on('response', onResponse);
  void sample();
  const timer = setInterval(() => void sample(), 1000);
  return () => {
    active = false;
    clearInterval(timer);
    page.off('response', onResponse);
  };
}
