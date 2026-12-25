# Private Git enrollment and release hold

A trusted enrollment authority must validate the authenticated actor, active connection and organization admission, the stable GitHub account ID, the App's installation ID, the selected repository ID and its canonical full name. Record the maximum allowed operation in GitHubGitEnrollment. No user-facing endpoint accepts an enrollment row. Do not populate it from form fields or infer membership from a matching repository name. The isolated signer verifies the App installation when minting a single-repository token. Revocation marks the row revoked. Keep historical reservations classified private.

The authority rechecks project or organization write admission, the connector catalog and the current connection owner. With the connection's credential, it reads the fixed GitHub API identity and repository-by-ID endpoints before authorizing an operation. Redirects are disallowed. Responses to the transport contain no credentials. The authority process needs access to the connection store and its decryptor; restrict that access separately from the signer and from all Git processes. Its grant-signing key is distinct from the GitHub App signing key.

## Database review

The SQL in up.sql is a fresh, additive candidate migration for the branch's four GitHubGit tables. Apply it only to a schema without an earlier prototype version. No migration executes at service startup. For an existing prototype database, inventory the schema and existing bindings first. Grant the product database identity only the command and reservation operations required for its role. Provisioning an enrollment writer and verifying its service identity are separate deployment decisions.

Drain new commands, stop the authority and transport, and revoke active leases before rollback. down.sql locks all four tables, refuses to drop any nonempty table and preserves the records for operator review. Keep the private source classification on existing projects. A pending import after a crash is operator-visible evidence and must not be auto-deleted.

## Local entry points

The isolated authority entry point is services/start-private-git-authority.mjs. It requires its explicit enable flag, authority-only TLS material and grant key, peer certificate fingerprints, a persistent application database, the existing connector decryptor and schema. Keep the App private key exclusively in the independent signer. The API's ordinary entry point still needs a trusted transport/admission dispatcher. Do not enable private imports by supplying an in-process test broker or by passing user credentials to a workspace.

Run `node --test services/private-git-authority/crash-api.pglite.test.mjs` for the offline regression. It applies the repository migrations to on-disk PGlite, starts the actual Fastify import route with PrismaApiStore, kills the API after the project and manifest transaction commits, and reopens through the ordinary API entry point. The repository and initial private broker are synthetic. Reopening checks the original project ID and the exported file bytes. Replaying the reservation with no broker returns 503. The same regression tests cross-account denial, a rollback during manifest insertion, and two concurrent imports competing for a single remaining quota slot.

For native PostgreSQL with pgvector, `node --test services/private-git-authority/crash-api.receipt.mjs` creates a disposable database accessible exclusively through its own Unix socket and runs the same assertions. Native multi-session lock behavior, installation reauthorization and workspace activation after restart require separate validation.
