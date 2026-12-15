import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from '@playwright/test';
import { parse } from 'yaml';
// eslint-disable-next-line no-restricted-imports -- Standalone test runner imports outside the app alias.
import { observeWorkspaceStartup } from '../../tests/e2e/helpers/workspace-startup-evidence.js';
import { failureCollector } from './failure-collector.js';

test('Chromium failed status reaches the scheduled artifact directory', async (t) => {
  // Launch before opening the fixture server so a missing binary fails immediately.
  const browser = await chromium.launch({ executablePath: process.env.FIXTURE_CHROMIUM });
  t.after(() => browser.close());

  const root = await mkdtemp('/tmp/receipt-'),
    parent = await mkdtemp(root + '/vc-private-');
  const salt = 'b'.repeat(64),
    key = 'ws-private-fixture',
    ns = 'private-namespace';
  const server = createServer((req, res) => {
    if (req.url?.endsWith('/status')) {
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          id: key,
          status: 'failed',
          metadata: { managerWorkspace: { id: key, status: 'failed', error: 'PRIVATE-MESSAGE' } },
        }),
      );
    } else {
      res.setHeader('Content-Type', 'text/html');
      res.end(
        '<div class="bolt-project-statusbar-workspace" data-workspace-id="ws-private-fixture"><strong>Error</strong></div>',
      );
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  const addr = server.address();
  assert(addr && typeof addr === 'object');

  const url = 'http://127.0.0.1:' + addr.port;
  const previous = { ...process.env };

  const env = {
    GITHUB_ACTIONS: 'true',
    RUNNER_ENVIRONMENT: 'github-hosted',
    RUNNER_OS: 'Linux',
    GITHUB_EVENT_NAME: 'schedule',
    GITHUB_REF: 'refs/heads/main',
    GITHUB_WORKFLOW_REF: 'openaxcloud/vibecore/.github/workflows/e2e-runtime.yml@refs/heads/main',
    RUNNER_TEMP: root,
    VC_FAILURE_SALT: salt,
  };

  const wf = parse(await readFile('.github/workflows/e2e-runtime.yml', 'utf8'));

  const upload = wf.jobs['e2e-runtime'].steps.find(
    (step: { name: string }) => step.name === 'Upload sanitized runtime evidence',
  );
  assert.equal(upload.with.name, 'runtime-diagnostics-light');
  assert.ok(upload.with.path.split('\n').includes('runtime-diagnostics/'));

  try {
    for (const mode of ['cpu', 'ambiguous', 'off']) {
      const dir = await mkdtemp(parent + '/failure-'),
        output = join(root, mode, 'runtime-diagnostics');
      await mkdir(output, { recursive: true });
      Object.assign(process.env, env, { VC_FAILURE_DIR: dir });

      if (mode === 'off') {
        delete process.env.VC_FAILURE_DIAGNOSTIC;
      } else {
        process.env.VC_FAILURE_DIAGNOSTIC = '1';
      }

      const page = await browser.newPage();

      // Keep the real browser on this fixture origin.
      await page.route('**/*', (route) =>
        new URL(route.request().url()).origin === url ? route.continue() : route.abort(),
      );
      await page.goto(url);

      const stop = observeWorkspaceStartup(page, 0, url, output);
      const stopTerminal = observeWorkspaceStartup(page, 0, url, output, 'terminal');

      let calls = 0;

      const pod = {
        metadata: { name: 'workspace-' + key, namespace: ns, uid: 'PRIVATE-UID' },
        spec: { containers: [{ resources: { requests: { cpu: '250m' } } }] },
        status: {
          conditions: [
            {
              type: 'PodScheduled',
              status: 'False',
              reason: 'Unschedulable',
              message: 'PRIVATE-MESSAGE Insufficient cpu',
            },
          ],
        },
      };
      const poll = failureCollector(
        process.env,
        root,
        dir,
        ns,
        salt,
        async () => {
          calls++;
          return JSON.stringify({ items: mode === 'ambiguous' ? [pod, pod] : [pod] });
        },
        output,
      );

      try {
        await page.evaluate(
          async (path) => {
            await (await fetch(path)).json();
          },
          '/api/runtime/workspaces/' + key + '/status',
        );

        const path = join(output, 'workspace-scheduling-0.json');

        if (mode === 'off') {
          await poll();
          assert.equal(calls, 0);
          await assert.rejects(readFile(dir + '/failure-0'), { code: 'ENOENT' });
          await assert.rejects(readFile(path), { code: 'ENOENT' });
          await assert.rejects(readFile(join(output, 'workspace-scheduling-terminal-0.json')), { code: 'ENOENT' });
        } else {
          let raw = '';

          const deadline = Date.now() + 1800;

          while (!raw && Date.now() < deadline) {
            await poll();
            raw = await readFile(path, 'utf8').catch(() => '');

            if (!raw) {
              await new Promise((resolve) => setTimeout(resolve, 10));
            }
          }

          const terminalPath = join(output, 'workspace-scheduling-terminal-0.json');

          while (Date.now() < deadline && !(await readFile(terminalPath).catch(() => null))) {
            await poll();
            await new Promise((resolve) => setTimeout(resolve, 10));
          }

          const terminalRaw = await readFile(terminalPath, 'utf8');
          assert.deepEqual(JSON.parse(terminalRaw).categories, JSON.parse(raw).categories);
          assert.doesNotMatch(terminalRaw, /private|ws-|[0-9a-f]{64}|Insufficient/i);
          assert.equal(calls, 2);

          const r = JSON.parse(raw);
          assert.deepEqual(
            Object.keys(r).sort(),
            [
              'categories',
              'failureAt',
              'priorPodPresent',
              'relation',
              'requestedMilliCPU',
              'retry',
              'sampledAt',
              'scheduling',
            ].sort(),
          );
          assert.equal(r.retry, 0);
          assert.ok(r.sampledAt >= r.failureAt && r.sampledAt - r.failureAt <= 2000);
          assert.deepEqual(r.categories, mode === 'cpu' ? ['cpu'] : ['unknown']);
          assert.equal(r.scheduling, mode === 'cpu' ? 'unschedulable' : 'unknown');
          assert.equal(r.requestedMilliCPU, mode === 'cpu' ? 250 : null);
          assert.equal(r.relation, 'unknown');
          assert.equal(r.priorPodPresent, null);
          assert.doesNotMatch(raw, /private|ws-|[0-9a-f]{64}|Insufficient/i);
        }
      } finally {
        stopTerminal();
        stop();
        await page.close();
      }
    }
  } finally {
    for (const name of [...Object.keys(env), 'VC_FAILURE_DIR', 'VC_FAILURE_DIAGNOSTIC']) {
      if (previous[name] === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = previous[name];
      }
    }
    server.closeAllConnections();
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});
