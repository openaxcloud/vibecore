import { createHmac } from 'node:crypto';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import type { Page, Response } from '@playwright/test';
// eslint-disable-next-line no-restricted-imports -- Standalone test runner imports outside the app alias.
import {
  attemptSuffix,
  permitsFailureMarker,
  writeMarker,
  type FailureScenario,
} from '../../../scripts/private-runtime-recipe/failure-marker.js';

// eslint-disable-next-line no-restricted-imports -- Standalone test runner imports outside the app alias.
import { workspaceManagerMessage } from '../../../services/workspace-manager/src/public-i18n.js';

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
  for (const locale of ['en', 'fr'] as const) {
    reasons.set(workspaceManagerMessage(key, locale), key);
  }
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
  scenario: FailureScenario = 'preview',
  projectId?: string,
) {
  if (![0, 1, 2].includes(retry) || (scenario !== 'preview' && !permitsFailureMarker(process.env))) {
    return () => undefined;
  }

  const file = directory + '/workspace-startup-' + attemptSuffix(scenario, retry) + '.json';
  const startedAt = new Date().toISOString();
  const unknown = { apiStatus: 0, workspace: 'unknown', manager: 'unknown' };
  const replies = new Map<string, { latest: typeof unknown; firstFailure?: { order: number; reason: string } }>();

  let sequence = 0;
  let active = true;
  let sampling = false;
  let notified = false;

  async function remember(response: Response) {
    const url = new URL(response.url());
    const match = /^\/api\/runtime\/workspaces\/([^/]+)\/status$/.exec(url.pathname);

    if (!match || (url.origin !== new URL(apiBaseUrl).origin && url.origin !== new URL(page.url()).origin)) {
      return;
    }

    if (
      response.request().method() !== 'GET' ||
      response.fromServiceWorker() ||
      response.frame() !== page.mainFrame()
    ) {
      return;
    }

    const id = decodeURIComponent(match[1]);
    const result = { ...unknown, apiStatus: response.status() };
    const observedAt = Date.now();
    const order = ++sequence;
    const entry = replies.get(id) ?? { latest: result };
    entry.latest = result;
    replies.delete(id);
    replies.set(id, entry);

    if (replies.size > 8) {
      replies.delete(replies.keys().next().value!);
    }

    if (!response.ok()) {
      return;
    }

    const body = await response.json();

    if (body?.id !== id) {
      return;
    }

    result.workspace = state(body.status);

    const manager = body.metadata?.managerWorkspace;

    if (manager?.id !== id) {
      return;
    }

    result.manager = state(manager.status);

    if (scenario === 'static-running') {
      const { VC_FAILURE_SALT: salt, VC_FAILURE_DIR: dir, RUNNER_TEMP: root } = process.env;
      if (
        !active ||
        notified ||
        !salt ||
        !/^[a-f0-9]{64}$/.test(salt) ||
        !dir ||
        !root ||
        result.workspace !== 'pending' ||
        result.manager !== 'pending' ||
        !projectId ||
        manager.projectId !== projectId ||
        new URL(page.url()).hostname !== '127.0.0.1' ||
        new URL(apiBaseUrl).hostname !== '127.0.0.1'
      )
        return;
      const shown = await page
        .locator('.bolt-project-statusbar-workspace:visible')
        .evaluateAll((nodes) => (nodes.length === 1 ? nodes[0].getAttribute('data-workspace-id') : null));
      if (!active || notified || shown !== id || order !== sequence) return;
      notified = true;
      const tag = (value: string) => createHmac('sha256', salt).update(value).digest('hex');
      await writeMarker(root, dir, retry, observedAt, tag(id), scenario, tag(projectId));
      return;
    }

    if (
      result.workspace === 'failed' &&
      result.manager === 'failed' &&
      (!entry.firstFailure || order < entry.firstFailure.order)
    ) {
      entry.firstFailure = { order, reason: reasons.get(manager.error) ?? 'unknown' };

      const at = Date.now();
      const salt = process.env.VC_FAILURE_SALT;
      const dir = process.env.VC_FAILURE_DIR;

      if (
        !permitsFailureMarker(process.env) ||
        !process.env.RUNNER_TEMP ||
        !active ||
        notified ||
        !salt ||
        !dir ||
        !/^[a-f0-9]{64}$/.test(salt) ||
        new URL(page.url()).hostname !== '127.0.0.1' ||
        new URL(apiBaseUrl).hostname !== '127.0.0.1'
      ) {
        return;
      }

      const shown = await page
        .locator('.bolt-project-statusbar-workspace:visible')
        .evaluateAll((nodes) => (nodes.length === 1 ? nodes[0].getAttribute('data-workspace-id') : null));

      if (!active || notified || shown !== id || entry.firstFailure.order !== order) {
        return;
      }

      notified = true;

      await writeMarker(
        process.env.RUNNER_TEMP,
        dir,
        retry,
        at,
        createHmac('sha256', salt).update(id).digest('hex'),
        scenario,
        process.env.VC_FAILURE_CPU_BUDGET === '1' && projectId && manager.projectId === projectId
          ? createHmac('sha256', salt).update(projectId).digest('hex')
          : undefined,
      );
    }
  }

  const onResponse = (response: Response) => remember(response).catch(() => undefined);

  async function sample() {
    if (sampling || !active) {
      return;
    }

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

      if (!active) {
        return;
      }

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
  if (scenario === 'static-running')
    return () => {
      active = false;
      page.off('response', onResponse);
    };
  void sample();

  const timer = setInterval(() => void sample(), 1000);

  return () => {
    active = false;
    clearInterval(timer);
    page.off('response', onResponse);
  };
}
