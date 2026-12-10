import assert from 'node:assert/strict';
import { test } from 'vitest';
import { verifyLocalTarget } from './preview-republish-preflight.js';

const name = 'vc-private-0123456789abcdef';
const context = 'kind-' + name;
const env = { PRIVATE_RUNTIME_RECIPE_ID: name, RUNTIME_API_E2E_NAMESPACE: name, KUBECONFIG: '/fixture/kubeconfig' };

function projection() {
  return {
    'current-context': context,
    contexts: [{ name: context, context: { cluster: context, user: context, namespace: '' } }],
    clusters: [{ name: context, cluster: { server: 'https://127.0.0.1:43210', 'certificate-authority-data': true } }],
    users: [{ name: context, user: { 'client-certificate-data': true, 'client-key-data': true } }],
  };
}
test('kind with implicit or matching namespace', () => {
  for (const namespace of ['', name]) {
    const config = projection();
    config.contexts[0].context.namespace = namespace;
    verifyLocalTarget(env, () => config);
  }
});
test('a missing kubeconfig stops before inspection', () => {
  let inspected = false;
  assert.throws(
    () =>
      verifyLocalTarget({ ...env, KUBECONFIG: undefined }, () => {
        inspected = true;
      }),
    /required/,
  );
  assert.equal(inspected, false);
});

for (const [label, mutate] of Object.entries({
  context: (c: ReturnType<typeof projection>) => {
    c['current-context'] = 'other';
  },
  namespace: (c: ReturnType<typeof projection>) => {
    c.contexts[0].context.namespace = 'other';
  },
  endpoint: (c: ReturnType<typeof projection>) => {
    c.clusters[0].cluster.server = 'https://remote.invalid:43210';
  },
  proxy: (c: ReturnType<typeof projection>) => {
    Object.assign(c.clusters[0].cluster, { 'proxy-url': true });
  },
})) {
  test('reject mismatched ' + label, () => {
    const config = projection();
    mutate(config);
    assert.throws(() => verifyLocalTarget(env, () => config), /offline/);
  });
}
