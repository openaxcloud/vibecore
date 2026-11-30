import { writeFileSync } from 'node:fs';
import type { FullResult, Reporter, TestCase, TestResult, TestStep } from '@playwright/test/reporter';

import { readmeStages } from './diagnostics.mjs';

export default class ReadmeProof implements Reporter {
  private _passed = false;
  private readonly _stages = new Map(readmeStages.map((stage) => [stage, 'pending']));

  private _active = 'outside-step';
  private _firstFailure?: string;

  onStepBegin(_test: TestCase, _result: TestResult, step: TestStep) {
    if (step.category === 'test.step' && this._stages.has(step.title)) {
      this._active = step.title;
      console.log(`README started: ${step.title}`);
    }
  }

  onStepEnd(_test: TestCase, _result: TestResult, step: TestStep) {
    if (step.category === 'test.step' && this._stages.has(step.title)) {
      if (step.error) this._firstFailure ??= step.title;
      this._active = 'outside-step';
      this._stages.set(step.title, step.error ? 'failed' : 'passed');
    }
  }

  onTestEnd(test: TestCase, result: TestResult) {
    this._passed = test.parent.project()?.name === 'chromium' && result.status === 'passed';
  }

  async onEnd(result: FullResult): Promise<{ status: 'passed' | 'failed' }> {
    const passed =
      result.status === 'passed' && this._passed && [...this._stages.values()].every((value) => value === 'passed');
    if (!passed) {
      console.log(`README failed: ${this._firstFailure ?? this._active}`);
    }
    writeFileSync(
      'private-runtime-evidence/readme.json',
      JSON.stringify({ passed, stages: Object.fromEntries(this._stages) }),
    );

    return { status: passed ? 'passed' : 'failed' };
  }
}
