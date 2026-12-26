import { createPublicKey, verify } from 'node:crypto';

export function verifyQualificationAttestation(role, snapshot, signature, trustAnchor) {
  const refuse = () => {
    throw Object.assign(new Error(), { code: 'QUALIFICATION_ATTESTATION_REQUIRED' });
  };
  if (
    !['web', 'issuer', 'gateway'].includes(role) ||
    typeof trustAnchor !== 'string' ||
    !trustAnchor.startsWith('-----BEGIN PUBLIC KEY-----') ||
    !/^[A-Za-z0-9_-]{86}$/.test(signature)
  )
    refuse();
  const key = createPublicKey(trustAnchor);
  const message = Buffer.from('vibecore/qualification/operational-approval/v1\0' + role + '\0' + snapshot);
  if (key.asymmetricKeyType !== 'ed25519' || !verify(null, message, key, Buffer.from(signature, 'base64url'))) refuse();
  const gate = JSON.parse(snapshot);
  const now = Date.now();
  if (
    !Number.isSafeInteger(gate.checkedAt) ||
    !Number.isSafeInteger(gate.expires) ||
    gate.checkedAt > now ||
    gate.expires <= now ||
    gate.expires - gate.checkedAt > 300000
  )
    refuse();
  for (const condition of ['edgeCoverage', 'endpoints', 'directBackendExclusion', 'tls', 'postgres16', 'rollback']) {
    if (typeof gate.evidence?.[condition] !== 'string' || !/^[0-9a-f]{64}$/.test(gate.evidence[condition])) refuse();
  }
}
