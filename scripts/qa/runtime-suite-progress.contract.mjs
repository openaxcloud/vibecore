import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const reporter = path.join(root, 'scripts/qa/runtime-suite-progress.ts');

test('retry and abrupt termination preserve the allowlisted preview receipt', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'runtime-receipt-'));
  let child;
  let closed;
  let boundaries = '';
  try {
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'runtime-receipt-fixture', private: true }));
    symlinkSync(path.join(root, 'node_modules'), path.join(dir, 'node_modules'), 'dir');
    mkdirSync(path.join(dir, 'tests/e2e'), { recursive: true });
    writeFileSync(
      path.join(dir, 'tests/e2e/preview-runtime.spec.ts'),
      `
      import { test } from '@playwright/test';
      test('preview window options stay readable and interactive in light theme', async ({}, info) => {
        console.log('PRIVATE product stdout');
        console.error('PRIVATE product stderr');
        await test.step('Register synthetic user', async () => {
          if (!info.retry) throw new Error('PRIVATE fixture content');
        });
        await test.step('Wait for running workspace', async () => {
          await test.step('PRIVATE nested title', () => new Promise(() => {}));
        });
      });
    `,
    );
    child = spawn(
      'pnpm',
      [
        'exec',
        'sh',
        '-c',
        'RUNTIME_PROGRESS_FD3=1 exec playwright "$@" 3>&1 > suite.log 2>&1',
        'sh',
        'test',
        '--workers=1',
        '--retries=1',
        '--reporter=' + reporter,
      ],
      {
        cwd: dir,
        detached: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      },
    );
    child.stdout.on('data', (chunk) => {
      boundaries += chunk;
    });
    closed = new Promise((resolve) => child.once('close', resolve));
    const file = path.join(dir, 'runtime-diagnostics/remaining-chromium.json');
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      if (existsSync(file) && JSON.parse(readFileSync(file)).lastStep?.label === 'Wait for running workspace') break;
      if (child.exitCode !== null) throw new Error('Playwright exited before retry reached the wait');
      await pause(25);
    }
    process.kill(-child.pid, 'SIGKILL');
    await closed;
    child = undefined;
    const receipt = JSON.parse(readFileSync(file));
    assert.deepEqual(receipt.lastStep, {
      label: 'Wait for running workspace',
      retry: 1,
      durationMs: null,
      state: 'started',
    });
    assert.equal(typeof receipt.firstFailure.durationMs, 'number');
    assert.equal(new Date(receipt.firstFailure.at).toISOString(), receipt.firstFailure.at);
    assert.deepEqual(receipt.firstFailure, {
      source: { file: 'tests/e2e/preview-runtime.spec.ts', line: 3 },
      at: receipt.firstFailure.at,
      workspaceAlias: null,
      ready: null,
      schedulingReason: null,
      label: 'Register synthetic user',
      retry: 0,
      durationMs: receipt.firstFailure.durationMs,
      errorClass: 'step-error',
    });
    assert.ok(!JSON.stringify(receipt).includes('PRIVATE'));
    assert.equal(receipt.state, 'started');
    const events = boundaries
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line).remainingChromium);
    assert.deepEqual(
      events.map((e) => [e.retry, e.state]),
      [
        [0, 'started'],
        [0, 'failed'],
        [1, 'started'],
      ],
    );
    assert.ok(events.every((e) => e.source.file === 'tests/e2e/preview-runtime.spec.ts' && Number.isInteger(e.at)));
    assert.deepEqual(
      events.map((e) => Object.keys(e).sort()),
      events.map(() => ['at', 'durationMs', 'retry', 'source', 'state']),
    );
    assert.deepEqual(
      events.map((e) => Object.keys(e.source).sort()),
      events.map(() => ['file', 'line']),
    );
    assert.equal(events[0].durationMs, null);
    assert.ok(Number.isFinite(events[1].durationMs) && events[1].durationMs >= 0);
    assert.equal(events[2].durationMs, null);
    assert.ok(!boundaries.includes('PRIVATE'));
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) process.kill(-child.pid, 'SIGKILL');
    if (closed) await closed;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('first critical failure keeps its own context across retry and the next scenario', async () => {
  const { default: Progress } = await import('./runtime-suite-progress.ts');
  const snapshots = new Map();
  const reporter = new Progress();
  reporter.persist = (name, value) => snapshots.set(name, structuredClone(value));
  const receipt = () => snapshots.get('runtime-diagnostics/remaining-chromium.json');
  const file = 'tests/e2e/critical-paths.spec.ts';
  const critical = {
    title: 'critical path: preview iframe loads imported app content',
    location: { file: path.resolve(file), line: 49 },
  };
  const failed = { retry: 0, status: 'failed', duration: 100 };
  const step = { category: 'test.step', title: 'import-zip', duration: 12, error: { message: 'PRIVATE' } };
  reporter.onTestBegin(critical, failed);
  reporter.onStepEnd(critical, failed, step);
  const first = receipt().firstFailure;
  assert.deepEqual(first, {
    source: { file, line: 49 },
    label: 'import-zip',
    retry: 0,
    durationMs: 12,
    errorClass: 'step-error',
    at: new Date(first.at).toISOString(),
    workspaceAlias: null,
    ready: null,
    schedulingReason: null,
  });
  reporter.onTestEnd(critical, failed);
  const retry = { ...failed, retry: 1 };
  reporter.onTestBegin(critical, retry);
  reporter.onStepEnd(critical, retry, { ...step, title: 'workspace-running' });
  reporter.onTestEnd(critical, retry);
  const next = { title: 'PRIVATE', location: { file: path.resolve('tests/e2e/dashboard.spec.ts'), line: 7 } };
  reporter.onTestBegin(next, failed);
  reporter.onStepEnd(next, failed, { ...step, title: 'PRIVATE' });
  reporter.onTestEnd(next, failed);
  assert.deepEqual(receipt().current, { file: 'tests/e2e/dashboard.spec.ts', line: 7 });
  assert.deepEqual(receipt().firstFailure, first);
  assert.ok(!JSON.stringify([...snapshots.values()]).includes('PRIVATE'));
});
