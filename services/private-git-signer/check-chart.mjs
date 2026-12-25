// Offline render only. The example Secret is a reference, never created here.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseAllDocuments } from 'yaml';

const chart = fileURLToPath(new URL('../../infra/helm/private-git-signer', import.meta.url));

function render(args) {
  const output = execFileSync('helm', ['template', 'fixture', chart, '--namespace', 'fixture-signer', ...args], {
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
assert.deepEqual(manifests.map((x) => x.kind).sort(), ['Deployment', 'NetworkPolicy', 'Service', 'ServiceAccount']);

const spec = manifests.find((x) => x.kind === 'Deployment').spec.template.spec;
assert.equal(spec.automountServiceAccountToken, false);
assert.equal(spec.containers.length, 1);
assert.deepEqual(
  spec.volumes.map((x) => x.secret.secretName),
  ['fixture-only'],
);
assert.equal(spec.containers[0].volumeMounts[0].readOnly, true);

const policy = manifests.find((x) => x.kind === 'NetworkPolicy').spec;
assert.deepEqual(policy.ingress[0].from, [
  {
    namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': 'fixture-transport' } },
    podSelector: { matchLabels: { app: 'private-git-transport' } },
  },
]);
assert.deepEqual(
  policy.egress.flatMap((rule) => rule.to.map((dest) => dest.ipBlock?.cidr).filter(Boolean)),
  ['192.0.2.1/32'],
);
