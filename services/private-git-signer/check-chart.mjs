// Offline render only. The example Secret is a reference, never created here.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseAllDocuments } from 'yaml';

const signerChart = fileURLToPath(new URL('../../infra/helm/private-git-signer', import.meta.url));
const wireChart = fileURLToPath(new URL('../../infra/helm/private-git-wire', import.meta.url));

function render(args, chart = signerChart, namespace = 'fixture-signer') {
  const output = execFileSync('helm', ['template', 'fixture', chart, '--namespace', namespace, ...args], {
    encoding: 'utf8',
  });
  return parseAllDocuments(output)
    .map((doc) => doc.toJS())
    .filter(Boolean);
}
assert.deepEqual(render([]), []);

const manifests = render([
  '--set',
  'enabled=true',
  '--set-string',
  'image=fixture.invalid/signer@sha256:' + '0'.repeat(64),
  '--set-string',
  'credentialsSecret=fixture-only',
  '--set-string',
  'authorityOrigin=https://authority.fixture.invalid:8443',
  '--set-string',
  'transportNamespace=fixture-transport',
  '--set-string',
  'authorityNamespace=fixture-authority',
  '--set-string',
  'githubCidrs[0]=192.0.2.1/32',
]);

function peer(namespace, app, label = 'app') {
  return {
    namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': namespace } },
    podSelector: { matchLabels: { [label]: app } },
  };
}

function checkIdentity(resources, name, secret, mount, keys) {
  assert.deepEqual(resources.map((r) => r.kind).sort(), ['Deployment', 'NetworkPolicy', 'Service', 'ServiceAccount']);

  const template = resources.find((r) => r.kind === 'Deployment').spec.template;
  assert.deepEqual(template.metadata.labels, { app: name });

  const service = resources.find((r) => r.kind === 'Service').spec;
  assert.deepEqual(service.selector, { app: name });
  assert.equal(service.type ?? 'ClusterIP', 'ClusterIP');

  const sa = resources.find((r) => r.kind === 'ServiceAccount');
  const pod = template.spec;
  assert.equal(sa.metadata.name, name);
  assert.equal(sa.automountServiceAccountToken, false);
  assert.equal(pod.serviceAccountName, name);
  assert.equal(pod.automountServiceAccountToken, false);
  assert.equal(pod.initContainers, undefined);
  assert.equal(pod.containers.length, 1);

  const [c] = pod.containers;
  assert.equal(c.envFrom, undefined);
  assert.ok(c.env.every((e) => !e.valueFrom));
  assert.equal(pod.volumes.length, 1);
  assert.equal(pod.volumes[0].secret.secretName, secret);
  assert.deepEqual(
    pod.volumes[0].secret.items,
    keys.map((key) => ({ key, path: key })),
  );
  assert.deepEqual(c.volumeMounts, [{ name: pod.volumes[0].name, mountPath: mount, readOnly: true }]);

  const policy = resources.find((r) => r.kind === 'NetworkPolicy').spec;
  assert.deepEqual(policy.podSelector, { matchLabels: { app: name } });
  assert.deepEqual(policy.policyTypes, ['Ingress', 'Egress']);

  return policy;
}

const policy = checkIdentity(manifests, 'private-git-signer', 'fixture-only', '/var/run/signer', [
  'app-id',
  'private-key',
  'tls.key',
  'tls.crt',
  'ca.crt',
  'authority.pub',
  'transport.fingerprint',
]);
assert.deepEqual(render([], wireChart, 'fixture-transport'), []);

const wire = render(
  [
    '--set',
    'enabled=true',
    '--set-string',
    'image=fixture.invalid/wire@sha256:' + '1'.repeat(64),
    '--set-string',
    'credentialsSecret=fixture-wire',
    '--set-string',
    'apiNamespace=fixture-api',
    '--set-string',
    'apiPodLabel=api',
    '--set-string',
    'authorityNamespace=fixture-authority',
    '--set-string',
    'signerNamespace=fixture-signer',
  ],
  wireChart,
  'fixture-transport',
);

const network = checkIdentity(wire, 'private-git-transport', 'fixture-wire', '/var/run/private-git-wire', [
  'tls.key',
  'tls.crt',
  'ca.crt',
  'api.fingerprint',
  'signer.fingerprint',
  'authority.fingerprint',
]);

const mtls = [{ protocol: 'TCP', port: 8443 }];

const dns = {
  to: [peer('kube-system', 'kube-dns', 'k8s-app')],
  ports: [
    { protocol: 'UDP', port: 53 },
    { protocol: 'TCP', port: 53 },
  ],
};

const authority = { to: [peer('fixture-authority', 'private-git-authority')], ports: mtls };
assert.deepEqual(network.ingress, [{ from: [peer('fixture-api', 'api')], ports: mtls }]);
assert.deepEqual(network.egress, [authority, dns, { to: [peer('fixture-signer', 'private-git-signer')], ports: mtls }]);
assert.deepEqual(policy.ingress, [{ from: [peer('fixture-transport', 'private-git-transport')], ports: mtls }]);
assert.deepEqual(policy.egress, [
  authority,
  dns,
  { to: [{ ipBlock: { cidr: '192.0.2.1/32' } }], ports: [{ protocol: 'TCP', port: 443 }] },
]);
