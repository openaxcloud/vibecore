import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'vitest';

// Test only the receipt consumer. Never run Playwright or connect to a cluster.
for (const volume of ['match', 'mismatch', 'unavailable', 'missing']) {
  test('saved volume evidence: ' + volume, (t) => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'volume-proof-'));
    t.onTestFinished(() => fs.rmSync(cwd, { recursive: true, force: true }));
    const dir = path.join(cwd, 'private-runtime-evidence');
    const commit = 'a'.repeat(40);
    const env = { PATH: cwd, GITHUB_SHA: commit };
    const run = (arg) => spawnSync(process.execPath, [path.join(import.meta.dirname, 'outcome.cjs'), arg], { cwd, env });
    assert.equal(run('init').status, 0);
    const proof = JSON.stringify({
      commit, savedVersion: true, podEndpointReady: true, anonymousResponses: 2,
      httpStatus: 200, exactCalculation: true, network: 'local',
    });
    const preview = JSON.stringify({ previewMatched: true, manifest: 'match', runtimeFile: 'match', volume, calculator: 'match' });
    fs.writeFileSync(path.join(cwd, 'timeout'), [
      '#!/bin/sh',
      "echo '" + proof + "' >private-runtime-evidence/dynamic-publication.json",
      volume === 'missing' ? 'exit 0' : "echo '" + preview + "' >private-runtime-evidence/saved-preview.json",
    ].join('\n') + '\n', { mode: 0o700 });
    // A previous successful read must not rescue a missing current receipt.
    fs.writeFileSync(path.join(dir, 'saved-preview.json'), JSON.stringify({ volume: 'match' }));
    const ok = volume === 'match';
    assert.equal(run('run').status, ok ? 0 : 1);
    const status = JSON.parse(fs.readFileSync(path.join(dir, 'dynamic-publication-status.json'), 'utf8'));
    assert.equal(status.state, ok ? 'passed' : 'missing_or_invalid_proof');
    assert.equal(fs.existsSync(path.join(dir, 'dynamic-publication.json')), ok);
  });
}
