import assert from 'node:assert/strict';
import { test } from 'node:test';
import { previewStage } from './preview-stage.js';

test('off by default; enabled output has only stage metadata and preserves errors', async (t) => {
  const log = t.mock.method(console, 'log', () => {});
  Object.assign(process.env, {
    VC_FAILURE_DIAGNOSTIC: '',
    GITHUB_ACTIONS: 'true',
    RUNNER_ENVIRONMENT: 'github-hosted',
    RUNNER_OS: 'Linux',
    GITHUB_EVENT_NAME: 'schedule',
    GITHUB_REF: 'refs/heads/main',
    GITHUB_WORKFLOW_REF: 'openaxcloud/vibecore/.github/workflows/e2e-runtime.yml@refs/heads/main',
  });
  const network = t.mock.method(globalThis, 'fetch', () => {
    throw Error('unexpected fetch');
  });
  await previewStage(0, 'running', async () => {});
  assert.equal(log.mock.callCount(), 0);
  assert.equal(network.mock.callCount(), 0);
  process.env.VC_FAILURE_DIAGNOSTIC = '1';
  await previewStage(1, 'iframe', async () => {});
  const error = Error('fixture-only');
  await assert.rejects(
    previewStage(1, 'marker', async () => {
      throw error;
    }),
    (e) => e === error,
  );
  const records = log.mock.calls.map((c) => JSON.parse(c.arguments[0]));
  assert.deepEqual(
    records.map((r) => r.state),
    ['start', 'passed', 'start', 'failed'],
  );
  for (const r of records) {
    assert.deepEqual(Object.keys(r), ['scenario', 'retry', 'stage', 'state', 'at']);
    assert.ok(Number.isFinite(r.at));
  }
  log.mock.mockImplementation(() => {
    throw Error('diagnostic sink unavailable');
  });
  await assert.rejects(
    previewStage(1, 'marker', async () => {
      throw error;
    }),
    (e) => e === error,
  );
});
