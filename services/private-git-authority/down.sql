-- Stop/drain every user of this registry first. A live binding or reservation
-- requires operator review; dropping it could silently change push routing.
DO $$ BEGIN
  LOCK TABLE "GitHubPrivateImport" IN ACCESS EXCLUSIVE MODE;
  IF EXISTS (SELECT 1 FROM "GitHubPrivateImport") THEN
    RAISE EXCEPTION 'PRIVATE_GIT_REGISTRY_NOT_EMPTY';
  END IF;
  DROP TABLE "GitHubGitCommand";
  DROP TABLE "GitHubGitGrant";
  DROP TABLE "GitHubPrivateImport";
END $$;
