# Cloud Build receipts in continuous deployment

Each selected tier submits once. The blocking command still uses the gated source tree and the same build flags. A copy of the tier configuration in the runner's temporary directory adds Cloud Build metadata tags. The original configuration must match the file in the gated archive. The tags identify this invocation with a fresh random value, full target SHA, workflow run and attempt, tier, repository hash and configuration hash. The verifier itself comes from the workflow commit so that an older explicitly selected target need not contain it.

## What a receipt proves

The verifier looks up the random invocation tag in the selected project and region. [Cloud Build tag filters](https://cloud.google.com/build/docs/view-build-results) are separate from image tags. The lookup requests at most two matches to detect ambiguity. Every returned ID must agree with the submission ID when present and with any earlier observation. The [Build resource](https://docs.cloud.google.com/build/docs/api/reference/rest/v1/projects.builds) must match the expected resource name, tags and submitted substitutions. The final status and signing step must both be successful. Each expected name in results.images must occur exactly once with a valid digest. The commit and latest outputs for each image must agree within the build, including the runtime deps image.

Before recording a rebuilt service in services.json, the workflow checks the exact registry reference, digest, run, attempt, tier and build ID against that receipt. A different image signed by the same key fails this check. Existing scans, SBOM creation, signature verification, SHA gates, manifest generation, deployment and rollback remain in place. Carried images retain their existing provenance path.

This is an authenticated build metadata comparison. It relies on the trusted checkout, staging process, runner and Cloud Build account. The tags are caller-provided metadata. They do not independently attest to the contents of the uploaded source archive or the identity of a human principal.

## Failure handling

- A missing acknowledgement or a nonzero CLI exit can recover only from one matching, successful build with complete proof. A malformed or conflicting ID stops the job.
- A transport failure, empty lookup or active build can receive at most three lookup invocations in total. Delays are 0, 5 and 15 seconds before the respective reads. Each command has a 15-second timeout. The CLI may paginate or retry HTTP requests internally. The normal blocking submit keeps its existing timeout.
- Terminal failure, internal error, cancellation, inconsistent identity, duplicate responses, failed signing or mismatched outputs stop the job. No automatic rebuild, re-sign or promotion of a failed build is allowed. Missing step timestamps do not establish that no work occurred.
- Inspect the build-receipts artifact for the run and attempt. Each tier records an intent and observations in events.jsonl and a receipt.json only after successful reconciliation. Inputs are recorded as a hash. The upload runs even on ordinary step failures. Loss of the runner before upload can lose the local journal. A new manual workflow attempt has independent state and can submit new builds. Check prior receipts and provider state before a manual restart.

## Offline validation

Run `python3 scripts/qa/test-build-receipts.py -v` on Linux with Python 3, PyYAML, Bash and jq. The tests execute the workflow shell and the actual receipt helper with a captive gcloud executable. They use real retry delays. No credentials, cloud builds, image pushes or cluster access are needed. Check the deployed environment separately for Cloud Build list permission, filter availability, resource names and complete image output metadata before adopting the change. A missing capability fails closed.
