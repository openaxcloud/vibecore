// Local fixtures only. The operational attestor's signing key must never be mounted in a service.
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
const signer = generateKeyPairSync('ed25519');
export const fixtureAnchor = signer.publicKey.export({ type: 'spki', format: 'pem' });
export function fixtureApproval(role, gate) {
  const evidence = Object.fromEntries(
    ['edgeCoverage', 'endpoints', 'directBackendExclusion', 'tls', 'postgres16', 'rollback'].map((k) => [
      k,
      createHash('sha256')
        .update('synthetic fixture only: ' + k)
        .digest('hex'),
    ]),
  );
  const snapshot = JSON.stringify({ ...gate, checkedAt: Date.now(), evidence });
  return {
    snapshot,
    signature: sign(
      null,
      Buffer.from('vibecore/qualification/operational-approval/v1\0' + role + '\0' + snapshot),
      signer.privateKey,
    ).toString('base64url'),
  };
}
