import assert from 'node:assert/strict';

export function requirePublicationAuthority(option: string | undefined) {
  if (option === undefined || option === '0') return;
  assert.equal(option, '1', 'Invalid VC_TRIAL_PUBLICATION option');
  throw new Error('Publication blocked: effective deployment destination and authorization for this bench are unattested');
}

type Scope = { project: string; workspace: string };
type FileRevision = Scope & { path: string; sha256: string };
type Release = Scope & { id: string; status: string; url: string };

// Pure correlation only. The caller must independently verify the destination and authority before submitting.
export function correlatePublication(
  saved: FileRevision, reopened: FileRevision, previousIds: readonly string[], releases: readonly Release[],
  copied: string, approvedOrigin: string,
) {
  for (const field of ['project', 'workspace', 'path', 'sha256'] as const) {
    assert.ok(saved[field]);
    assert.equal(reopened[field], saved[field]);
  }
  assert.match(saved.sha256, /^[a-f0-9]{64}$/);
  const candidates = releases.filter(row => row.project === saved.project && !previousIds.includes(row.id));
  assert.equal(candidates.length, 1, 'Expected one new deployment for this project');
  const [release] = candidates;
  assert.ok(release.id);
  assert.equal(release.workspace, saved.workspace);
  assert.equal(release.status, 'READY');
  assert.equal(copied, release.url);
  const url = new URL(copied);
  assert.equal(url.protocol, 'https:');
  assert.equal(url.origin, approvedOrigin);
  assert.ok(!url.username && !url.password && !url.search && !url.hash);
  assert.ok(copied === url.origin || copied === url.origin + '/');
  assert.match(url.hostname, /^(?:[a-z0-9-]+\.)+[a-z]{2,}$/);
  assert.ok(!/(^|\.)(localhost|local|internal|test|invalid|example|e-code\.ai)$/.test(url.hostname));
  return { project: saved.project, workspace: saved.workspace, savedSha256: saved.sha256,
    release: { deployment: release.id, url: release.url }, copied, publishedContent: 'not_observed' as const };
}
