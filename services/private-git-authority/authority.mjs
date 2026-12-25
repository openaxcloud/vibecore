import { createHash, randomBytes, sign } from 'node:crypto';

const denied = () => Object.assign(new Error(), { status: 403 });

const fields = [
  'actorId',
  'organizationId',
  'projectId',
  'workspaceId',
  'connectionId',
  'reservationId',
  'installationId',
  'repositoryId',
  'op',
  'phase',
  'digest',
  'peer',
  'aud',
  'nonce',
  'iat',
  'exp',
];
const fingerprint = (grant) =>
  createHash('sha256')
    .update(JSON.stringify(fields.map((key) => grant[key])))
    .digest('hex');

/*
 * Construct in the independent authority process. currentAccess must use the current
 * user connection AND server-side org/project admission, including suspension/catalog state.
 */
export function createWireAuthority({ registry, db, currentAccess, takeCommand, signingKey, transportFingerprint }) {
  if (
    !registry ||
    !db ||
    typeof currentAccess !== 'function' ||
    typeof takeCommand !== 'function' ||
    signingKey?.asymmetricKeyType !== 'ed25519' ||
    !transportFingerprint
  ) {
    throw denied();
  }

  async function authorize(scope) {
    const binding = await registry.wireBinding(scope);

    if (!binding) {
      throw denied();
    }

    const current = await currentAccess(binding, scope.op);

    if (
      !current ||
      current.projectWrite !== true ||
      current.id !== binding.repositoryId ||
      current.fullName !== binding.fullName ||
      current.read !== true ||
      (scope.op === 'push' && current.write !== true)
    ) {
      throw denied();
    }

    return { id: current.id, fullName: current.fullName, read: true, write: current.write === true };
  }

  return {
    authorize,
    async issue(commandId) {
      const scope = await takeCommand(commandId);

      if (!scope) {
        throw denied();
      }

      if (
        !['clone', 'push'].includes(scope.op) ||
        !['rpc', 'discovery'].includes(scope.phase) ||
        !/^[a-f0-9]{64}$/.test(scope.digest)
      ) {
        throw denied();
      }

      await authorize(scope);

      const now = Math.floor(Date.now() / 1000);
      const grant = {};

      for (const key of fields.slice(0, 11)) {
        grant[key] = scope[key];
      }
      Object.assign(grant, {
        aud: 'private-git-signer-v1',
        peer: transportFingerprint,
        nonce: randomBytes(32).toString('hex'),
        iat: now,
        exp: now + 25,
      });
      await db.query(
        'DELETE FROM "GitHubGitGrant" WHERE nonce IN (SELECT nonce FROM "GitHubGitGrant" WHERE expires <= CURRENT_TIMESTAMP ORDER BY expires LIMIT 64)',
      );
      await db.query('INSERT INTO "GitHubGitGrant" (nonce, fingerprint, expires) VALUES ($1,$2,to_timestamp($3))', [
        grant.nonce,
        fingerprint(grant),
        grant.exp,
      ]);

      const payload = Buffer.from(JSON.stringify(grant)).toString('base64url');

      return payload + '.' + sign(null, Buffer.from(payload), signingKey).toString('base64url');
    },
    async consume(grant) {
      if (grant.peer !== transportFingerprint || grant.aud !== 'private-git-signer-v1') {
        return false;
      }

      await authorize(grant);

      const result = await db.query(
        'DELETE FROM "GitHubGitGrant" WHERE nonce=$1 AND fingerprint=$2 AND expires>CURRENT_TIMESTAMP RETURNING nonce',
        [grant.nonce, fingerprint(grant)],
      );

      return result.rows.length === 1;
    },
  };
}
