-- Verified installation enrollment. Only the isolated enrollment authority writes this table.
CREATE TABLE "GitHubGitEnrollment" (
  "organizationId" text NOT NULL,
  "actorId" text NOT NULL,
  "connectionId" text NOT NULL,
  "installationId" bigint NOT NULL CHECK ("installationId" BETWEEN 1 AND 9007199254740991),
  "repositoryId" bigint NOT NULL CHECK ("repositoryId" BETWEEN 1 AND 9007199254740991),
  "fullName" text NOT NULL,
  "permission" text NOT NULL CHECK ("permission" IN ('read','write')),
  "revokedAt" timestamptz,
  PRIMARY KEY ("organizationId","actorId","connectionId","installationId","repositoryId")
);
CREATE TABLE "GitHubPrivateImport" (
  "reservationId" uuid PRIMARY KEY,
  "reservedProjectId" text NOT NULL UNIQUE,
  "organizationId" text NOT NULL,
  "actorId" text NOT NULL,
  "connectionId" text NOT NULL,
  "installationId" bigint NOT NULL CHECK ("installationId" BETWEEN 1 AND 9007199254740991),
  "repositoryId" bigint NOT NULL CHECK ("repositoryId" BETWEEN 1 AND 9007199254740991),
  "fullName" text NOT NULL,
  "permission" text NOT NULL CHECK ("permission" IN ('read','write')),
  "expectedEntriesHash" bytea,
  "claimedAt" timestamptz,
  "expiresAt" timestamptz NOT NULL DEFAULT (CURRENT_TIMESTAMP + interval '10 minutes'),
  "projectId" text REFERENCES "Project"(id) ON DELETE CASCADE,
  "workspaceId" text REFERENCES "Workspace"(id) ON DELETE RESTRICT,
  "revokedAt" timestamptz,
  CHECK ("projectId" IS NULL OR "projectId" = "reservedProjectId"),
  CHECK ("workspaceId" IS NULL OR "projectId" IS NOT NULL)
);
-- Preserve the classification on unlink/revocation. Reads revalidate membership,
-- connection and project link. Deleting a connection cannot make the repo public.
CREATE TABLE "GitHubGitGrant" (
  nonce text PRIMARY KEY,
  fingerprint text NOT NULL,
  expires timestamptz NOT NULL
);
CREATE INDEX "GitHubGitGrant_expiry" ON "GitHubGitGrant" (expires);
CREATE TABLE "GitHubGitCommand" (
  id uuid PRIMARY KEY,
  scope jsonb NOT NULL,
  expires timestamptz NOT NULL DEFAULT (CURRENT_TIMESTAMP + interval '25 seconds')
);
CREATE INDEX "GitHubGitCommand_expiry" ON "GitHubGitCommand" (expires);
