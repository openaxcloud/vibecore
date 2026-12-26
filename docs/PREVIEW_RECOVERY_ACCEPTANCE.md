# Preview recovery acceptance

Use an isolated project with an index.html, README selected, the default two tabs and a saved chat. Keep all services local. No model request is needed.

## Reproduction and expected behavior

1. Enter the IDE from the project list without a panel parameter on desktop. With no serving preview, the old view showed README content. Check that the new view offers Start preview and View code. Use Enter on View code and confirm the saved text is present. A direct editor link must still open the editor.
2. Withhold a port event for an older working site A. Refuse the next launch B, then deliver A's port. Previously the run state switched to running and the failure disappeared. On desktop open the available preview. On mobile and tablet start in chat and select Preview. Inspect the frame heading, not only its URL.
3. Check that the earlier failure is still announced, the latest changes are unverified, and Restart preview remains available. No raw exception should appear in this warning. Press Space on Dismiss and check that the warning closes. Check another project for stale warnings.
4. Repeat with a working launch and no earlier failure. The frame must display the site without an invented error. Neither case establishes which source revision is running.

Local Chromium checks used a synthetic filesystem and launch events, a real saved project and a loopback React page built from its exported source. Desktop 1512 px (FR), mobile 390 px (EN) and tablet 820 px (FR) covered the delayed port. Desktop also covered disconnection, explicit code selection, direct editor link and a healthy launch. Component tests cover batched events, scope change, retry callback, dismissal and disabled launch while starting or stopping. This warning is in memory for the current project view. It is not a durable run history.

## Separate publication check

In an isolated API test store, import a two-file static project, request a static preview deployment and open its URL in a fresh Chromium context with no cookies or authorization headers. Change Friday's menu to Saturday's in the draft and reload the first URL. Deploy again and open both URLs separately. Locally the first URL retained Friday, the second showed Saturday and the menu button revealed the dessert on all four visits. The build fixture copied the two files from the exported archive. Deployment routes and anonymous asset serving ran locally.

Before release, repeat on an authorized deployment with a real provider and a physical Safari device. Submit a free-form request, interact with the generated page, request a change, interrupt a launch, recover and reopen. Verify the intended revision against a run receipt when available. Confirm the anonymous public link, assets and interaction outside the author session before and after republishing. Do not infer a public release or a working backend from the local static test.
