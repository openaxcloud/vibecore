const { test } = require('node:test');
const assert = require('node:assert/strict');
const { publicationConfig, validReceipt } = require('./receipt.cjs');

const sha = 'a'.repeat(40);
const hash = 'b'.repeat(64);
const mode = 'preview-republish';
const legacy = {
  commit: sha,
  savedVersion: true,
  podEndpointReady: true,
  anonymousResponses: 2,
  httpStatus: 200,
  exactCalculation: true,
  network: 'local',
};
const first = { projectId: 'project', workspaceId: 'workspace', id: 'a', version: 'A' };
const second = { ...first, id: 'b', previousDeployment: 'a', version: 'B' };
const proof = { ...legacy, contract: mode, first, second, savedSha256: hash, reopenedSha256: hash };

test('selects exactly one configuration and rejects unknown options', () => {
  assert.equal(publicationConfig(), 'playwright.config.ts');
  assert.equal(publicationConfig(mode), 'preview-republish.config.ts');
  assert.throws(() => publicationConfig('other'));
});
test('each mode accepts its own complete receipt only', () => {
  assert.equal(validReceipt(legacy, sha), true);
  assert.equal(validReceipt(proof, sha, mode), true);
  assert.equal(validReceipt(legacy, sha, mode), false);
  assert.equal(validReceipt(proof, sha), false);
});
for (const [label, overrides] of Object.entries({
  stale: { commit: 'c'.repeat(40) },
  project: { second: { ...second, projectId: 'other' } },
  workspace: { second: { ...second, workspaceId: 'other' } },
  missingWorkspace: { first: { ...first, workspaceId: undefined } },
  reusedId: { second: { ...second, id: first.id } },
  unlinked: { second: { ...second, previousDeployment: undefined } },
  oldVersion: { second: { ...second, version: first.version } },
  differentBytes: { reopenedSha256: 'c'.repeat(64) },
  malformedHash: { savedSha256: 'short', reopenedSha256: 'short' },
  anonymous: { anonymousResponses: 1 },
  http: { httpStatus: 404 },
  calculation: { exactCalculation: false },
  missing: { second: undefined },
})) {
  test('rejects ' + label, () => assert.equal(validReceipt({ ...proof, ...overrides }, sha, mode), false));
}
