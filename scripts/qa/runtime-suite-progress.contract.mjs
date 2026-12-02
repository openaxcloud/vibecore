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
  try {
    symlinkSync(path.join(root, 'node_modules'), path.join(dir, 'node_modules'), 'dir');
    mkdirSync(path.join(dir, 'tests/e2e'), { recursive: true });
    writeFileSync(
      path.join(dir, 'tests/e2e/preview-runtime.spec.ts'),
      `
      import { test } from '@playwright/test';
      test('preview window options stay readable and interactive in light theme', async ({}, info) => {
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
      process.execPath,
      [
        path.join(root, 'node_modules/@playwright/test/cli.js'),
        'test',
        '--workers=1',
        '--retries=1',
        '--reporter=' + reporter,
      ],
      { cwd: dir, detached: true, stdio: 'ignore' },
    );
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
    assert.deepEqual(receipt.firstFailure, {
      label: 'Register synthetic user',
      retry: 0,
      durationMs: receipt.firstFailure.durationMs,
      errorClass: 'step-error',
    });
    assert.ok(!JSON.stringify(receipt).includes('PRIVATE'));
    assert.equal(receipt.state, 'started');
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) process.kill(-child.pid, 'SIGKILL');
    if (closed) await closed;
    rmSync(dir, { recursive: true, force: true });
  }
});
