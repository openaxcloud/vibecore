# Local preview port selection

Run `node preview-port-proof.mjs` with workspace dependencies, Chromium at
`/usr/bin/chromium` and loopback port 4166 free. The other application listens
on an ephemeral port. Both respond with distinct documents.

On base `6585064bad819981adc4893afe197faf3d702114`, Preview owns selection.
The badge observes the mounted frame through PreviewRecoveryProvider. It does
not write a selection or change project memory. When mounted views disagree,
the badge cannot report a single port. With no view mounted it reports a
number only for a sole live candidate.

The Chromium host renders Preview, PortDropdown and PreviewRuntimeBadge with
PreviewsStore, the remote runtime adapter and local fixture endpoints. At 390
and 1440 pixels in both French and English, the check follows the initial
selection, manually selects the second server, changes viewport and returns to
the first server. It checks the frame document, port label, badge, accessible
name and tooltip. PreviewRuntimeBadge.spec.tsx covers split views.

The host replaces the workbench shell and omits IDE styles. It does not test
device hardware, runtime reconnection, or the authenticated application.
