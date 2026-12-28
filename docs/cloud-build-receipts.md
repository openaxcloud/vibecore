# Cloud Build receipts in continuous deployment

Each selected tier submits once. The blocking command still uses the gated source tree and the same build flags. A copy of the tier configuration in the runner's temporary directory adds Cloud Build metadata tags. The original configuration must match the file in the gated archive. The tags identify this invocation with a fresh random value, full target SHA, workflow run and attempt, tier, repository hash and configuration hash. The verifier itself comes from the workflow commit so that an older explicitly selected target need not contain it.

## What a receipt proves

The verifier reads an acknowledged build by its exact ID. Only when the CLI returns no ID does it look up the random invocation tag in the selected project and region. [Cloud Build tag filters](https://cloud.google.com/build/docs/view-build-results) are separate from image tags. The lookup requests at most two matches to detect ambiguity. Every returned ID must agree with the submission ID when present and with any earlier observation. The [Build resource](https://docs.cloud.google.com/build/docs/api/reference/rest/v1/projects.builds) must match the expected resource name, tags and submitted substitutions. The build and its push, cosign fetch and signing steps must all report success. Each expected name in results.images must occur exactly once with a valid digest. The commit and latest outputs for each image must agree within the build, including the runtime deps image.

Before recording a rebuilt service in services.json, the workflow checks the exact registry reference, digest, run, attempt, tier and build ID against that receipt. A different image signed by the same key fails this check. Existing scans, SBOM creation, signature verification, SHA gates, manifest generation, deployment and rollback remain in place. Carried images retain their existing provenance path.

This is an authenticated build metadata comparison. It relies on the trusted checkout, staging process, runner and Cloud Build account. The tags are caller-provided metadata. They do not independently attest to the contents of the uploaded source archive or the identity of a human principal.

## Public API and permission boundary

| Operation | Contract | Local decision |
| --- | --- | --- |
| Acknowledged ID | [Regional get](https://docs.cloud.google.com/build/docs/api/reference/rest/v1/projects.locations.builds/get) requires `cloudbuild.builds.get` and returns a Build | Accept one JSON object matching the ID. No list fallback on read failure. |
| Lost acknowledgement | [Regional list](https://docs.cloud.google.com/build/docs/api/reference/rest/v1/projects.locations.builds/list) requires `cloudbuild.builds.list` | Expect an array from [gcloud builds list](https://docs.cloud.google.com/sdk/gcloud/reference/builds/list) with JSON formatting. Reject multiple matches and raw [REST pages](https://docs.cloud.google.com/build/docs/api/reference/rest/v1/ListBuildsResponse) to avoid silently ignoring a page token. |
| Output identity | The public Build schema describes IDs as strings, digest results as named images and tags as metadata | Require a lowercase UUID, exact project and location resource name and one SHA-256 digest for every configured output. These additional conventions are local restrictions. |

The [IAM role catalogue](https://docs.cloud.google.com/iam/docs/roles-permissions/cloudbuild) includes both reads in Cloud Build Editor. The platform account mention in PLAN_REMAINING_UNIFIED.md does not establish that the CD identity has this role. setup-github-gcp.sh records registry and storage roles, and docs/RELEASE_GATE_ADMIN_ACTIONS.md identifies the workflow account by a secret reference. Neither establishes effective Cloud Build read permissions. No IAM changes or live calls were made. The two CLI output shapes, resource naming and output completeness still require operational confirmation.

The workflow checks freshness before each selected submission. An obsolete target cannot start a later tier. If a tier already produced evidence, its journal remains eligible for upload even when the next freshness check fails. See [target freshness](DEPLOYMENT_TARGET_FRESHNESS.md).

## Failure handling

- A missing acknowledgement or a nonzero CLI exit can recover only from one matching, successful build with complete proof. A malformed or conflicting ID stops the job.
- A transport failure, empty lookup or active build can receive at most three lookup invocations in total. Delays are 0, 5 and 15 seconds before the respective reads. Each command has a 15-second timeout. The CLI may paginate or retry HTTP requests internally. The normal blocking submit keeps its existing timeout.
- Terminal failure, internal error, cancellation, inconsistent identity, duplicate responses, failed signing or mismatched outputs stop the job. No automatic rebuild, re-sign or promotion of a failed build is allowed. Missing step timestamps do not establish that no work occurred.
- Inspect the build-receipts artifact for the run and attempt. Each tier records an intent and observations in events.jsonl and a receipt.json only after successful reconciliation. Inputs are recorded as a hash. The [upload step](https://github.com/actions/upload-artifact/blob/ea165f8d65b6e75b540449e92b4886f43607fa02/action.yml) runs after registry comparison and before the deployment gates. Its [always condition](https://docs.github.com/en/actions/reference/workflows-and-actions/expressions#always) covers ordinary failures whenever a submission step succeeded or failed. Eight exact paths allow only two JSON files per tier. The artifact contains build metadata, not source, command output, raw provider responses or credential files. No files is an error when the upload is expected. A lost runner before upload or an upload service failure can still lose the local journal. A new manual workflow attempt has independent state and can submit new builds. Check prior receipts and provider state before a manual restart.

## Offline validation

Run `python3 scripts/qa/test-build-receipts.py -v` on Linux with Python 3, PyYAML, Bash and jq. The tests execute the workflow shell and the actual receipt helper with a captive gcloud executable. They use real retry delays. No credentials, cloud builds, image pushes or cluster access are needed. The artifact test collects files according to the actual workflow paths and checks that synthetic private values stay out. It does not call the remote upload service.
