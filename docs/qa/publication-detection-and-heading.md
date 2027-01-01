# Publication panel checks

Run the following tests from the repository root with workspace dependencies installed.

```sh
node_modules/.bin/vitest run app/components/deploy/publication-heading.spec.tsx \
  'app/routes/projects.$projectId.deployments.delay.spec.ts' \
  app/components/deploy/DeployPublishCard.revalidation.spec.tsx
```

For browser checks, mount the two panels with an isolated memory router and synthetic rows. Use English and French at 390 and 1440 CSS pixels. Keep submissions local to the fixture.

1. Hold automatic detection open. Verify that the submit control stays disabled. Return an unknown mode with a localized workspace reason after 32 seconds. Verify the exact reason and the retry action. Leave a separate detection unanswered for 45 seconds and check that the message reports only the timeout.
2. Return an empty HTTP 200, malformed JSON or a target that is still pending. Verify that detection settles, no form submission is sent and only an explicit retry starts another request.
3. Return a static target on retry. Submit to the fixture and show its unique current READY preview receipt. The heading reads “Ready” or “Prête” and has no start time. Check that a missing or invalid link, duplicate ID or conflicting receipt cannot produce that heading.
4. Click Republish. While the request is pending the previous receipt must not announce success for the new request. Show BUILDING with a start time, then FAILED while retaining the previous success in history. Verify the failure heading. Select the historical version and verify that it is identified separately.
5. Present a new valid READY receipt for the latest version. Confirm that the ready heading returns. A receipt alone does not verify availability of its destination.

Reload with an HTTP preview receipt and verify the preview badge. Remove the environment or switch the URL to HTTP in production. Verify that neither the heading nor the badge claims readiness, the current card has no success steps or publication time, and historical addresses retain their existing access labels.

## Receipt selection contract

Pass the result of `publicationSelection(params, deployments, verified)` directly to
`PublicationReplit.currentDeployment` using the same rows. BaseChat does this before
rendering ProjectDeploymentsPanel. Never coalesce the result to the first row.

- `undefined` permits the implicit default only for a verified payload with zero or
  one row and no publication parameter. An empty history cannot establish success.
- `null` means there is no confirmed selection. This includes unverified data,
  multiple rows without a choice, repeated parameters and ambiguous IDs. The panel
  must show an unconfirmed badge with no current receipt, success steps or current link.
- An explicit row identifies a unique selection. Only the latest valid READY receipt
  can establish current success. An older selected version remains historical.

For a regression check, use a production row and an older preview row with the
same HTTP address. Selecting production must remain unconfirmed. Selecting preview
must identify a historical version. Omitting the prop with multiple rows bypasses
this contract and can let an older preview URL mask an invalid production URL.
Run `publication-heading.spec.tsx` and `publication-selection.spec.ts` together.

Exercise the version selector itself in French and English at 288, 390 and 1440 CSS pixels.
Change from the historical row to the newest row. Simulate an absent result by clearing the
selection with an empty publication parameter. Do not remove the parameter, which would
allow a single old row to become the default. A transport acknowledgement alone cannot
confirm publication. The IDE must read back one new, valid ID in the selected workspace.
Run the panel-write-readback tests alongside the component tests.
