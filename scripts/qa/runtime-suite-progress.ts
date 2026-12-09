import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { relative } from 'node:path';
import type { Reporter, TestCase, TestResult, TestStep } from '@playwright/test/reporter';

// Only publish source coordinates for known specs. Test titles, errors and output can contain fixture data.
const files = new Set([
  'tests/e2e/critical-paths.spec.ts',
  'tests/e2e/dashboard.spec.ts',
  'tests/e2e/mobile-device-matrix.spec.ts',
  'tests/e2e/preview-runtime.spec.ts',
  'tests/e2e/responsive-ide.spec.ts',
]);
const receipt = 'runtime-diagnostics/remaining-chromium.json';

const previewSteps = new Set([
  'Register synthetic user',
  'Create project',
  'Import ZIP',
  'Open IDE',
  'Wait for running workspace',
  'Open preview iframe',
  'Check preview window menu',
]);

type StepRecord = { label: string; retry: number; durationMs: number | null; state: 'started' | 'passed' | 'failed' };
type Failure = {
  label: string;
  retry: number;
  durationMs: number;
  errorClass: 'step-error' | 'timedOut' | 'interrupted' | 'failed';
};

function isPreviewMenu(test: TestCase) {
  return (
    test.title === 'preview window options stay readable and interactive in light theme' &&
    location(test)?.file === 'tests/e2e/preview-runtime.spec.ts'
  );
}

function location(test: TestCase) {
  const file = relative(process.cwd(), test.location.file);
  return files.has(file) ? { file, line: test.location.line } : null;
}

export default class RuntimeSuiteProgress implements Reporter {
  private first?: ReturnType<typeof location>;

  private lastStep: StepRecord | null = null;
  private firstFailure: Failure | null = null;

  private record(state: string, test?: TestCase, retry?: number) {
    const current = test ? location(test) : null;
    if (test && this.first === undefined) this.first = current;
    mkdirSync('runtime-diagnostics', { recursive: true });
    writeFileSync(
      receipt + '.tmp',
      JSON.stringify({
        state,
        first: this.first ?? null,
        current,
        retry,
        lastStep: this.lastStep,
        firstFailure: this.firstFailure,
      }),
    );
    renameSync(receipt + '.tmp', receipt);
  }

  private boundary(test: TestCase, result: TestResult, state: 'started' | TestResult['status']) {
    if (process.env.RUNTIME_PROGRESS_FD3 !== '1') return;
    const event = {
      at: Date.now(),
      source: location(test),
      retry: result.retry,
      state,
      durationMs: state === 'started' ? null : result.duration,
    };
    try {
      writeFileSync(3, JSON.stringify({ remainingChromium: event }) + '\n');
    } catch {
      // Losing the diagnostic stream cannot change the test result.
    }
  }

  onBegin() {
    this.record('collect-complete');
  }

  onTestBegin(test: TestCase, result: TestResult) {
    this.boundary(test, result, 'started');
    if (isPreviewMenu(test)) this.lastStep = null;
    this.record('started', test, result.retry);
  }

  onStepBegin(test: TestCase, result: TestResult, step: TestStep) {
    if (!isPreviewMenu(test) || step.category !== 'test.step' || !previewSteps.has(step.title)) return;
    this.lastStep = { label: step.title, retry: result.retry, durationMs: null, state: 'started' };
    this.record('started', test, result.retry);
  }

  onStepEnd(test: TestCase, result: TestResult, step: TestStep) {
    if (!isPreviewMenu(test) || step.category !== 'test.step' || !previewSteps.has(step.title)) return;
    this.lastStep = {
      label: step.title,
      retry: result.retry,
      durationMs: step.duration,
      state: step.error ? 'failed' : 'passed',
    };
    if (step.error) {
      this.firstFailure ??= {
        label: step.title,
        retry: result.retry,
        durationMs: step.duration,
        errorClass: 'step-error',
      };
    }
    this.record('started', test, result.retry);
  }

  onTestEnd(test: TestCase, result: TestResult) {
    this.boundary(test, result, result.status);
    if (
      isPreviewMenu(test) &&
      (result.status === 'failed' || result.status === 'timedOut' || result.status === 'interrupted')
    ) {
      const active = this.lastStep?.retry === result.retry && this.lastStep.state === 'started';
      this.firstFailure ??= {
        label: active ? this.lastStep!.label : 'outside-step',
        retry: result.retry,
        durationMs: result.duration,
        errorClass: result.status,
      };
    }
    this.record(result.status, test, result.retry);
  }
}
