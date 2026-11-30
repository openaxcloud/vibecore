import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'vitest';

test('browser wrapper preserves failures and reveals only approved stages', () => {
  const dir = mkdtempSync(join(tmpdir(), 'runtime-diagnostic-'));
  try {
    const wrapper = readFileSync('scripts/qa/runtime-e2e-browser.sh', 'utf8').replaceAll('/tmp/', dir + '/');
    const root = process.cwd();
    mkdirSync(join(dir, 'private-runtime-evidence'));
    const mock = (name, body) => writeFileSync(join(dir, name), '#!/bin/sh\n' + body, { mode: 0o700 });
    mock('curl', 'exit 0');
    mock(
      'pnpm',
      `case "$*" in
      *proof-reporter.ts*) node "$DRIVER" readme ;;
      *runtime-browser-proof.ts*) node "$DRIVER" orbit ;;
      *) exit 0 ;;
    esac`,
    );
    const driver = join(dir, 'driver.mjs');
    writeFileSync(
      driver,
      `
      import Orbit from '${resolve('scripts/qa/runtime-browser-proof.ts')}';
      import Readme from '${resolve('tests/private-runtime-readme/proof-reporter.ts')}';
      process.chdir(process.env.PROOF_DIR);
      const orbit = process.argv[2] === 'orbit';
      const reporter = orbit ? new Orbit() : new Readme();
      const fail = process.env.FAIL;
      for (const title of ['fake-sensitive-token', fail]) {
        const step = { title, category: 'test.step', error: { message: 'fake-sensitive-token' } };
        reporter.onStepBegin?.({}, {}, step);
        reporter.onStepEnd({}, {}, step);
      }
      if (!orbit) console.log('README failed: fake-sensitive-token');
      if (!orbit && fail.startsWith('Confirm')) await reporter.onEnd({ status: 'failed' });
      process.exitCode = Number(orbit ? fail.startsWith('orbit.') : fail.startsWith('Confirm'));
    `,
    );
    for (const [fail, status, label] of [
      ['orbit.open-form', 1, 'orbit.open-form: failed'],
      ['orbit.save-lead', 1, 'orbit.save-lead: failed'],
      ['Confirm PUT status 204', 1, 'README failed: Confirm PUT status 204'],
      ['Confirm manifest acknowledgement', 1, 'README failed: Confirm manifest acknowledgement'],
      ['', 0, 'Browser checks passed'],
    ]) {
      const result = spawnSync('bash', ['-c', wrapper], {
        cwd: root,
        encoding: 'utf8',
        timeout: 10000,
        env: {
          ...process.env,
          GITHUB_EVENT_NAME: '',
          PATH: dir + ':' + process.env.PATH,
          PROOF_DIR: dir,
          DRIVER: driver,
          FAIL: fail,
        },
      });
      assert.equal(result.status, status);
      assert.ok(result.stdout.includes(label), result.stdout + result.stderr);
      assert.doesNotMatch(result.stdout + result.stderr, /fake-sensitive-token/);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
