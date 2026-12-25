import { randomUUID } from 'node:crypto';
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
  source: NonNullable<ReturnType<typeof location>>;
  at: string;
  workspaceAlias: null;
  ready: null;
  schedulingReason: null;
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

function persistReceipt(file: string, value: object) {
  try {
    mkdirSync('runtime-diagnostics', { recursive: true });
    writeFileSync(file + '.tmp', JSON.stringify(value));
    renameSync(file + '.tmp', file);
  } catch {
    // A missing diagnostic must not change the Playwright verdict.
  }
}

const criticalSteps = new Set([
  'authenticate', 'create-project', 'import-zip', 'open-ide',
  'workspace-running', 'click-preview', 'iframe-visible', 'iframe-content',
]);

function isCriticalPreview(test: TestCase) {
  return location(test)?.file === 'tests/e2e/critical-paths.spec.ts' &&
    test.title === 'critical path: preview iframe loads imported app content';
}

export default class RuntimeSuiteProgress implements Reporter {
  protected persist = persistReceipt;

  private first?: ReturnType<typeof location>;

  private lastStep: StepRecord | null = null;
  private firstFailure: Failure | null = null;

  // One small atomic snapshot per attempt. A later retry or reporter process
  // gets a different path even when the previous process died during a step.
  private critical = new Map<
    TestResult,
    {
      attempt: string;
      stage: string | null;
      stageState: 'started' | 'passed' | 'failed' | null;
      durationMs: number | null;
    }
  >();

  private captureFailure(
    test: TestCase,
    result: TestResult,
    label: string,
    durationMs: number,
    errorClass: Failure['errorClass'],
  ) {
    const source = location(test);
    if (!source || this.firstFailure) return;
    // Reporter callbacks carry neither a workspace binding nor a contemporaneous pod observation.
    this.firstFailure = {
      source,
      label,
      retry: result.retry,
      durationMs,
      errorClass,
      at: new Date().toISOString(),
      workspaceAlias: null,
      ready: null,
      schedulingReason: null,
    };
  }

  private persistCritical(result: TestResult, status: 'started' | TestResult['status']) {
    const snapshot = this.critical.get(result);
    if (!snapshot) return;
    const file = `runtime-diagnostics/critical-preview-${snapshot.attempt}.json`;
    this.persist(file, { ...snapshot, retry: result.retry, status });
  }

  private record(state: string, test?: TestCase, retry?: number) {
    const current = test ? location(test) : null;
    if (test && this.first === undefined) this.first = current;
    this.persist(receipt, {
      state,
      first: this.first ?? null,
      current,
      retry,
      lastStep: this.lastStep,
      firstFailure: this.firstFailure,
    });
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
    if (isCriticalPreview(test)) {
      this.critical.set(result, { attempt: randomUUID(), stage: null, stageState: null, durationMs: null });
      this.persistCritical(result, 'started');
    }
    if (isPreviewMenu(test)) this.lastStep = null;
    this.record('started', test, result.retry);
  }

  onStepBegin(test: TestCase, result: TestResult, step: TestStep) {
    const critical = this.critical.get(result);
    if (critical && critical.stageState !== 'failed' && step.category === 'test.step' && criticalSteps.has(step.title)) {
      critical.stage = step.title;
      critical.stageState = 'started';
      critical.durationMs = null;
      this.persistCritical(result, 'started');
    }
    if (!isPreviewMenu(test) || step.category !== 'test.step' || !previewSteps.has(step.title)) return;
    this.lastStep = { label: step.title, retry: result.retry, durationMs: null, state: 'started' };
    this.record('started', test, result.retry);
  }

  onStepEnd(test: TestCase, result: TestResult, step: TestStep) {
    const critical = this.critical.get(result);
    if (critical && critical.stageState !== 'failed' && step.category === 'test.step' && criticalSteps.has(step.title)) {
      critical.stage = step.title;
      critical.stageState = step.error ? 'failed' : 'passed';
      critical.durationMs = step.duration;
      if (step.error) {
        this.captureFailure(test, result, step.title, step.duration, 'step-error');
        this.record('started', test, result.retry);
      }
      this.persistCritical(result, 'started');
    }
    if (!isPreviewMenu(test) || step.category !== 'test.step' || !previewSteps.has(step.title)) return;
    this.lastStep = {
      label: step.title,
      retry: result.retry,
      durationMs: step.duration,
      state: step.error ? 'failed' : 'passed',
    };
    if (step.error) {
      this.captureFailure(test, result, step.title, step.duration, 'step-error');
    }
    this.record('started', test, result.retry);
  }

  onTestEnd(test: TestCase, result: TestResult) {
    this.boundary(test, result, result.status);
    this.persistCritical(result, result.status);
    if (result.status === 'failed' || result.status === 'timedOut' || result.status === 'interrupted') {
      const critical = this.critical.get(result);
      let label = 'outside-step';
      if (critical?.stageState === 'started' && critical.stage) label = critical.stage;
      if (isPreviewMenu(test) && this.lastStep?.state === 'started' && this.lastStep.retry === result.retry) {
        label = this.lastStep.label;
      }
      this.captureFailure(test, result, label, result.duration, result.status);
    }
    this.critical.delete(result);
    this.record(result.status, test, result.retry);
  }
}
