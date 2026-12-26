import { decryptJson } from '@vibecore/security';
import type { ApiStore } from './store.js';

/** Invoked only by the isolated authority for the exact active, owned connection. */
export async function loadPrivateGitConnection(store: ApiStore, id: string, actorId: string) {
  const catalog = await store.getConnectorOAuthCatalog('github');

  if (catalog && !catalog.enabled) {
    throw Object.assign(new Error(), { status: 403 });
  }

  const row = await store.getUserConnectionById(id);

  if (
    !row ||
    row.userId !== actorId ||
    row.id !== id ||
    row.provider !== 'github' ||
    row.revokedAt ||
    row.status !== 'active' ||
    !row.accessTokenEncrypted
  ) {
    return undefined;
  }

  const { value } = decryptJson<{ value: string }>(row.accessTokenEncrypted);

  return {
    id,
    userId: actorId,
    provider: 'github',
    status: 'active',
    externalAccountId: row.externalAccountId,
    token: value,
  };
}
