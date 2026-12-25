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
