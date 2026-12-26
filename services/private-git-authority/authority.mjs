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

    /*
     * Recovery happens after the manifest exists and before a workspace is bound.
     * Validate the persisted tuple and live access without issuing a Git grant.
     */
    async confirmEnrollment(commandId) {
      const s = await takeCommand(commandId);

      if (s?.purpose !== 'confirmEnrollment') {
        throw denied();
      }

      const { rows } = await db.query(
        `SELECT * FROM "GitHubGitEnrollment" WHERE "organizationId"=$1 AND "actorId"=$2 AND "connectionId"=$3
        AND "installationId"=$4 AND "repositoryId"=$5 AND "fullName"=$6 AND permission=$7 AND "revokedAt" IS NULL`,
        [s.organizationId, s.actorId, s.connectionId, s.installationId, s.repositoryId, s.fullName, s.permission],
      );

      if (rows.length !== 1) {
        throw denied();
      }

      const binding = { ...rows[0], repositoryId: Number(rows[0].repositoryId) };
      const a = await currentAccess(binding, 'clone');

      if (
        !a?.projectWrite ||
        !a.read ||
        a.id !== s.repositoryId ||
        a.fullName !== s.fullName ||
        (s.permission === 'write' && !a.write)
      ) {
        throw denied();
      }

      return { confirmed: commandId };
    },
    async confirmRecovery(commandId) {
      const s = await takeCommand(commandId);

      if (s?.purpose !== 'confirmRecovery' || !['read', 'write'].includes(s.permission)) {
        throw denied();
      }

      const { rows } = await db.query(
        `SELECT g."reservedProjectId",g."actorId",g."organizationId",g."connectionId",
        g."repositoryId",g."fullName" FROM "GitHubPrivateImport" g
        JOIN "GitHubGitEnrollment" e ON e."actorId"=g."actorId" AND e."organizationId"=g."organizationId"
          AND e."connectionId"=g."connectionId" AND e."installationId"=g."installationId" AND e."repositoryId"=g."repositoryId"
          AND e."fullName"=g."fullName" AND e."revokedAt" IS NULL AND (e.permission='write' OR g.permission='read')
        JOIN "Project" p ON p.id=g."reservedProjectId" AND p."organizationId"=g."organizationId" AND p."deletedAt" IS NULL
          AND p."gitRepositoryUrl"='https://github.com/'||g."fullName"||'.git'
        WHERE g."reservationId"=$1 AND g."reservedProjectId"=$2 AND g."actorId"=$3 AND g."organizationId"=$4
          AND g."connectionId"=$5 AND g."installationId"=$6 AND g."repositoryId"=$7 AND g."fullName"=$8
          AND g.permission=$9 AND g."claimedAt" IS NOT NULL AND g."revokedAt" IS NULL
          AND (g."projectId"=p.id OR (g."projectId" IS NULL AND g."expiresAt">CURRENT_TIMESTAMP
            AND EXISTS (SELECT 1 FROM "ProjectIdeState" st WHERE st."projectId"=p.id AND st."updatedByUserId"=g."actorId"
             AND sha256(convert_to((st.state->'files'->'entries')::text,'UTF8'))=g."expectedEntriesHash")))`,
        [
          s.reservationId,
          s.projectId,
          s.actorId,
          s.organizationId,
          s.connectionId,
          s.installationId,
          s.repositoryId,
          s.fullName,
          s.permission,
        ],
      );

      if (rows.length !== 1) {
        throw denied();
      }

      const grant = rows[0];
      grant.repositoryId = Number(grant.repositoryId);

      const access = await currentAccess(grant, s.permission === 'write' ? 'push' : 'clone');

      if (
        access?.projectWrite !== true ||
        access.id !== s.repositoryId ||
        access.fullName !== s.fullName ||
        !access.read ||
        (s.permission === 'write' && !access.write)
      ) {
        throw denied();
      }

      return { confirmed: commandId };
    },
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
