import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parse } from 'yaml';
const read = (file) => readFileSync(new URL('../../../' + file, import.meta.url), 'utf8');
test('private rollback route is opt-in, release-specific and separate from ordinary HTTP', () => {
  const chart = 'infra/helm/platform/';
  assert.equal(parse(read(chart + 'values.yaml')).qualificationBackend.enabled, false);
  const service = read(chart + 'templates/qualification-backend.yaml');
  assert.match(service, /if \$backend.enabled/);
  assert.match(service, /type: ClusterIP/);
  assert.match(service, /vibecore\.dev\/qualification-role: "dedicated-chat"/);
  assert.match(service, /pod-template-hash: {{ \$backend.podTemplateHash/);
  assert.match(service, /targetPort: 3187/);
  assert.doesNotMatch(read(chart + 'templates/ingress.yaml'), /qual-chat|qualificationBackend|3187/);
  const server = read('server.mjs');
  assert.match(server, /const privatePort = 3187;/);
  assert.match(server, /!dedicated && port === privatePort/);
});
