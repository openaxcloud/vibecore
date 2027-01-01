import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';

const run = promisify(execFile);

for (const [scenario, guarantee] of [
  ['pinned', 'keeps the pinned Shell, workspace tabs, URL and focus unchanged'],
  ['normal', 'closes Shell and returns selection, URL and focus to Editor'],
  ['shared', 'keeps the other pane and its shared Shell in the workspace'],
]) {
  test(`desktop Shell close — ${guarantee}`, async ({}, info) => {
    test.skip(info.project.name !== 'chromium', 'The fixture runs desktop Chromium against the compiled IDE.');
    test.setTimeout(135_000);

    // Isolate the server bundle's timers, offline fetch replacement and process.exit from the worker.
    const { stdout } = await run(process.execPath, ['tests/fixtures/shell-close.mjs', scenario], {
      timeout: 120_000,
      killSignal: 'SIGKILL',
    });

    expect(stdout.split(/\r?\n/)).toContain(`PASS ${scenario}`);
  });
}
