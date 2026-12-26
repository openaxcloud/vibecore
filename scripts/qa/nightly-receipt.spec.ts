import { expect, test } from 'vitest';
import { resolve } from 'node:path';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import Reporter from './runtime-suite-progress.js';

test.each([true, false])('the first failure survives later preview errors, known=%s', (known) => {
  const dir = mkdtempSync(resolve(tmpdir(), 'receipt-'));
  const cwd = process.cwd();
  process.chdir(dir);
  try {
    const reporter = new Reporter();
    const attempt = (file: string, title: string, label: string) => {
      const spec = { title, location: { file: resolve(process.cwd(), 'tests/e2e/' + file + '.spec.ts'), line: 49 } };
      const result = { retry: 0, status: 'failed', duration: 10931 };
      const step = { category: 'test.step', title: label, duration: 23, error: { message: 'PRIVATE' } };
      reporter.onTestBegin(spec as never, result as never);
      reporter.onStepBegin(spec as never, result as never, step as never);
      reporter.onStepEnd(spec as never, result as never, step as never);
      reporter.onTestEnd(spec as never, result as never);
    };
    attempt(known ? 'critical-paths' : 'PRIVATE', known ? 'critical path: preview iframe loads imported app content' : 'PRIVATE', known ? 'click-preview' : 'PRIVATE');
    attempt('preview-runtime', 'preview window options stay readable and interactive in light theme', 'Wait for running workspace');
    const raw = readFileSync(resolve(dir, 'runtime-diagnostics/remaining-chromium.json'), 'utf8');
    expect(raw).not.toContain('PRIVATE');
    const receipt = JSON.parse(raw);
    expect(receipt.firstFailure.label).toBe(known ? 'click-preview' : 'outside-step');
    expect(receipt.firstFailureSource).toEqual(known ? { file: 'tests/e2e/critical-paths.spec.ts', line: 49 } : null);
    if (known) expect(receipt.firstFailure.durationMs).toBe(23);
  } finally {
    process.chdir(cwd);
    rmSync(dir, { recursive: true, force: true });
  }
});
