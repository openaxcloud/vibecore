/*
 * Instantiated exclusively inside the authority process. No Git command, checkout,
 * customer files, installation key or installation token belongs in this process.
 */
import { createWireAuthority } from './authority.mjs';
import { repositoryAccess } from './current-access.mjs';
import { createAuthorityServer } from './server.mjs';
import { gitCommands } from '#private-git-commands';
import { privateRepositoryRegistry } from '#private-git-registry';

export async function productAuthority({
  store,
  admission,
  loadConnection,
  tls,
  signingKey,
  transportFingerprint,
  signerFingerprint,
  request,
}) {
  const db = {
    query: async (sql, parameters = []) => ({ rows: await store.prisma.$queryRawUnsafe(sql, ...parameters) }),
  };

  // Check columns as well as relations before listening. Never migrate at startup.
  await db.query('SELECT "expectedEntriesHash" FROM "GitHubPrivateImport" LIMIT 0');
  await db.query('SELECT "permission","revokedAt" FROM "GitHubGitEnrollment" LIMIT 0');
  await db.query('SELECT scope FROM "GitHubGitCommand" LIMIT 0');
  await db.query('SELECT fingerprint FROM "GitHubGitGrant" LIMIT 0');

  const currentAccess = repositoryAccess({
    admission: (binding, operation) => admission(store, binding, operation),
    request,
    loadConnection: (id, actorId) => loadConnection(store, id, actorId),
  });
  const authority = createWireAuthority({
    registry: privateRepositoryRegistry(db),
    db,
    currentAccess,
    takeCommand: gitCommands(db).take,
    signingKey,
    transportFingerprint,
  });

  return createAuthorityServer({ authority, tls, transportFingerprint, signerFingerprint });
}
