# Internal private Git signer

Local review candidate. The ordinary API still returns 503 for private operations without a qualified transport. The connector proxy serves workspace-facing connector requests and uses a platform database connection and decryption secret. Mounting the GitHub App key there would expand that service's trust and failure domain.

The dedicated process accepts one smart-HTTP message per request. It authenticates the transport's TLS client certificate and its exact SHA-256 fingerprint. An independent authority signs the base64url payload with Ed25519. The signature covers audience, transport fingerprint, actor, organization, project, workspace, reservation, connection, installation, stable repository ID, operation, protocol phase, nonce, issue and expiration times, and request-body hash. A grant lasts at most 30 seconds. Only Git protocol bytes cross the response boundary. The signer performs the provider and Git requests itself and revokes the repository-scoped lease in a finally block.

## Required authority contract

The trusted transport and authorization service are prerequisites for enabling the production API. The authorization service must authenticate the signer by its client identity, bind the entire grant to a verified live reservation or project grant, and never issue certificates or signing credentials to workspace code.

* POST /v1/private-git/consume atomically claims the verified grant nonce once before its expiry across all replicas and restarts. Only a committed claim returns HTTP 200 with consumed set to true. A lost acknowledgement requires a fresh authorized grant.
* POST /v1/private-git/authorize revalidates the authenticated actor, organization membership and write admission, project, workspace, reservation, active connection, stable repository ID and installation. It checks current provider read/write permission for the operation. Return only id, fullName, read and write. When no active binding exists, fail closed.
* Restrict both endpoints to the signer's client identity. The authority public verification key is pinned in the signer. Rotation requires coordinated changes to the verifier, mTLS trust and fingerprint. An API subprocess running project Git must not have the transport mTLS key or authority signing key.

## Build and exercise locally

Run these commands from the repository root with the existing dependency installation.

```sh
node services/private-git-signer/build.mjs /tmp/private-git-signer-review/start.mjs
node --check /tmp/private-git-signer-review/start.mjs
node --test services/private-git-signer/service.test.mjs
```

The fixture starts a separate TLS signer process and an mTLS authority backed by a temporary on-disk PGlite registry. Commands and one-time grants are consumed by SQL. Two ordinary form actions reach the local API and two authenticated loopback Git repositories. The application store, provider permission answer and admission adapter are synthetic. Registry reopen and signer restart exercise separate boundaries. Processes share a Unix UID. Browser editing, production authorization, OS isolation and recovery of the complete API process still require verification.

Run `node services/private-git-signer/check-chart.mjs` with an existing Helm 3 binary for an offline default and opt-in render. Inspect effective Secret access and CNI separately before enablement.

## Deployment review and rollback

The standalone chart defaults to disabled and requires a pre-existing dedicated namespace, a digest-pinned image, an exclusive Secret, an authenticated HTTPS authority and operator-reviewed individual upstream IP addresses. Use a dedicated KSA without RBAC bindings or an API token. The signer has no shared workspace volume. Mount only the dedicated App ID/key, signer TLS key/certificate, CA, authority public key and transport fingerprint. Verify Secret read access, the image contents, peer certificate identities, DNS, provider address rotation and the enforcing CNI before enabling. Namespace policies are additive; the main platform chart contains a broad egress allow, so install the signer only into a separately reviewed namespace.

Default resource request is 50m CPU and 96 MiB RAM for one replica. An enabled replica consumes cluster capacity and is a single point of availability. Increasing replicas requires a shared one-time-grant authority and sizing for the bounded Git payloads. Credentials, namespace, image build, deployment and cloud resources are operator responsibilities. None are created by the disabled chart.

For rollback, stop issuing grants and disable private operations first. Revoke outstanding leases through the approved provider process, then remove the signer workload and rotate its dedicated credentials. Preserve import reservations and manifests. The registry rollback refuses populated storage. Process interruption can prevent immediate lease revocation; upstream expiry still applies.
