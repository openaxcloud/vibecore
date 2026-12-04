import { mkdir, rename, writeFile } from 'node:fs/promises';
import type { Page, Response } from '@playwright/test';

import { workspaceManagerMessage } from '../../../services/workspace-manager/src/public-i18n';

const reasons = new Map<string, string>();
for (const key of [
  'workspacePodFailed',
  'workspaceUnschedulable',
  'workspaceOomKilled',
  'workspaceCrashLoop',
  'workspaceContainerFailed',
  'workspaceStartFailed',
  'workspaceAdmissionUnconfirmed',
] as const) {
  for (const locale of ['en', 'fr'] as const) reasons.set(workspaceManagerMessage(key, locale), key);
}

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
  const replies = new Map<string, { latest: typeof unknown; firstFailure?: { order: number; reason: string } }>();
  let sequence = 0;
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
    const order = ++sequence;
    const entry = replies.get(id) ?? { latest: result };
    entry.latest = result;
    replies.delete(id);
    replies.set(id, entry);
    if (replies.size > 8) replies.delete(replies.keys().next().value!);
    if (!response.ok()) return;
    const body = await response.json();
    if (body?.id !== id) return;
    result.workspace = state(body.status);
    const manager = body.metadata?.managerWorkspace;
    if (manager?.id !== id) return;
    result.manager = state(manager.status);
    if (
      result.workspace === 'failed' &&
      result.manager === 'failed' &&
      (!entry.firstFailure || order < entry.firstFailure.order)
    ) {
      entry.firstFailure = { order, reason: reasons.get(manager.error) ?? 'unknown' };
    }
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
      const entry = badge?.id ? replies.get(badge.id) : undefined;
      const observation = {
        startedAt,
        observedAt: new Date().toISOString(),
        visible: !!badge,
        badge: state(badge?.label),
        ...(entry?.latest ?? unknown),
        ...(entry?.firstFailure ? { firstFailureReason: entry.firstFailure.reason } : {}),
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
