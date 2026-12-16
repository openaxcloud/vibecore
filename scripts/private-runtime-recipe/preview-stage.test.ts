import assert from 'node:assert/strict';
import { afterEach, test, vi } from 'vitest';
import { previewStage } from './preview-stage.js';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

test('off by default; enabled output has only stage metadata and preserves errors', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  for (const [key, value] of Object.entries({
    VC_FAILURE_DIAGNOSTIC: '',
    GITHUB_ACTIONS: 'true',
    RUNNER_ENVIRONMENT: 'github-hosted',
    RUNNER_OS: 'Linux',
    GITHUB_EVENT_NAME: 'schedule',
    GITHUB_REF: 'refs/heads/main',
    GITHUB_WORKFLOW_REF: 'openaxcloud/vibecore/.github/workflows/e2e-runtime.yml@refs/heads/main',
  }))
    vi.stubEnv(key, value);
  const network = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
    throw Error('unexpected fetch');
  });
  await previewStage(0, 'running', async () => {});
  assert.equal(log.mock.calls.length, 0);
  assert.equal(network.mock.calls.length, 0);
  vi.stubEnv('VC_FAILURE_DIAGNOSTIC', '1');
  await previewStage(1, 'iframe', async () => {});
  const error = Error('fixture-only');
  await assert.rejects(
    previewStage(1, 'marker', async () => {
      throw error;
    }),
    (e) => e === error,
  );
  const records = log.mock.calls.map((c) => JSON.parse(c[0]));
  assert.deepEqual(
    records.map((r) => r.state),
    ['start', 'passed', 'start', 'failed'],
  );
  for (const r of records) {
    assert.deepEqual(Object.keys(r), ['scenario', 'retry', 'stage', 'state', 'at']);
    assert.ok(Number.isFinite(r.at));
  }
  log.mockImplementation(() => {
    throw Error('diagnostic sink unavailable');
  });
  await assert.rejects(
    previewStage(1, 'marker', async () => {
      throw error;
    }),
    (e) => e === error,
  );
});
