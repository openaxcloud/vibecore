import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { relative } from 'node:path';
import type { Reporter, TestCase, TestResult } from '@playwright/test/reporter';

// Only publish source coordinates for known specs. Test titles, errors and output can contain fixture data.
const files = new Set([
  'tests/e2e/critical-paths.spec.ts',
  'tests/e2e/dashboard.spec.ts',
  'tests/e2e/mobile-device-matrix.spec.ts',
  'tests/e2e/preview-runtime.spec.ts',
  'tests/e2e/responsive-ide.spec.ts',
]);
const receipt = 'runtime-diagnostics/remaining-chromium.json';

function location(test: TestCase) {
  const file = relative(process.cwd(), test.location.file);
  return files.has(file) ? { file, line: test.location.line } : null;
}

export default class RuntimeSuiteProgress implements Reporter {
  private first?: ReturnType<typeof location>;

  private record(state: string, test?: TestCase, retry?: number) {
    const current = test ? location(test) : null;
    if (test && this.first === undefined) this.first = current;
    mkdirSync('runtime-diagnostics', { recursive: true });
    writeFileSync(receipt + '.tmp', JSON.stringify({ state, first: this.first ?? null, current, retry }));
    renameSync(receipt + '.tmp', receipt);
  }

  onBegin() {
    this.record('collect-complete');
  }

  onTestBegin(test: TestCase, result: TestResult) {
    this.record('started', test, result.retry);
  }

  onTestEnd(test: TestCase, result: TestResult) {
    this.record(result.status, test, result.retry);
  }
}
