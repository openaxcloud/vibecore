/*
 * Route the import to the matching server endpoint by repository host so one page
 * imports GitHub, GitLab and Bitbucket (each backed by its own per-provider,
 * org-scoped import route). SSH (git@host:org/repo) is normalised to a URL first.
 * Unknown hosts default to the GitHub endpoint (its schema still SSRF-validates).
 */
export function importEndpointForUrl(orgId: string, repositoryUrl: string): string {
  let host = '';

  try {
    host = new URL(repositoryUrl.trim().replace(/^git@([^:]+):/, 'https://$1/')).host.toLowerCase();
  } catch {
    host = '';
  }

  const provider = host.includes('gitlab') ? 'gitlab' : host.includes('bitbucket') ? 'bitbucket' : 'github';

  return `/orgs/${orgId}/projects/import/${provider}`;
}
