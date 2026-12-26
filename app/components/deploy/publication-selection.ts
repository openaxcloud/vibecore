import type { Deploiement } from './publication';

export function validPublicationId(id: unknown): id is string {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{1,256}$/u.test(id);
}

/** A query is a selection, never evidence of a successful deployment. */
export function publicationSelection(params: URLSearchParams, rows: readonly Deploiement[], verified: boolean) {
  const ids = params.getAll('publication');

  if (!verified) {
    return null;
  }

  if (!ids.length && rows.length <= 1) {
    return undefined;
  }

  if (ids.length !== 1 || !validPublicationId(ids[0])) {
    return null;
  }

  const matches = rows.filter((row) => row.id === ids[0]);

  return matches.length === 1 ? matches[0] : null;
}
