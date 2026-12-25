-- Stop/drain every user of this registry first. A live binding or reservation
-- requires operator review; dropping it could silently change push routing.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM "GitHubPrivateImport") THEN
    RAISE EXCEPTION 'PRIVATE_GIT_REGISTRY_NOT_EMPTY';
  END IF;
END $$;
DROP TABLE "GitHubPrivateImport";
