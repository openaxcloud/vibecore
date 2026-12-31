# Release Process

## Staging

1. Merge to `stable`.
2. Wait for `Production CI`, `Production E2E`, `Production Docker` and `Production Terraform`.
3. `Deploy Staging` runs automatically on `stable` or manually with an image tag.
4. Confirm smoke checks and synthetic health.

## Production

1. Merge validated pull requests into `main` through the repository's normal protection rules. Use an explicit squash title and message that do not contain CI-skip directives copied from intermediate commits.
2. Confirm Production CI, Production E2E, Security Analysis and Code Quality all succeeded on the **exact** `main` commit, with the push event and required jobs defined in `scripts/release-gate/required-checks.json`. Pull-request checks and manual check dispatches do not replace these push checks under the current policy.
3. The continuous production workflow (`.github/workflows/deploy-main.yml`) normally deploys runtime changes on push. If a valid, fully checked `main` commit needs a manual deployment, run the same workflow from `main`, provide that exact full commit SHA in `target_sha`, and retain the default protection settings. The exact-SHA release gate still applies.
4. If a squash message suppressed the push workflows, do not treat the pull-request tests or an absent workflow as a release approval. A reviewed follow-up commit on `main` with all mandatory push checks must precede deployment; never alter or bypass the gate to recover a release. Keep the product change traceable and verify that the intended runtime content is unchanged.
5. Review the rollback instructions in `docs/ROLLBACK.md` and the release manifest. Confirm successful rollout, running image IDs against the manifest, smoke checks and dashboards before reporting production delivery.

## Desktop

Run `Desktop Release` from a tag. Signing secrets are placeholders until the platform owner configures Apple and Windows signing credentials.

## Mobile

Android and iOS release workflows publish artifacts and documentation placeholders. iOS requires a macOS runner, Apple certificates, provisioning profiles and App Store Connect API credentials.
