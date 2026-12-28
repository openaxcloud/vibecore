# Local preview port and reconnect check

Review base `545724d4bdce5edef0a877161195cca6d3f0359f`. Run `node preview-port-proof.mjs`
with the workspace dependencies, Chromium at /usr/bin/chromium and loopback port
4166 free. The script uses synthetic projects and closes its servers on exit.

The Chromium host renders the actual Preview, PortDropdown, BaseChat runtime badge, project IDE memory,
PreviewsStore and remote runtime adapter. It supplies a minimal workbench and
loopback HTTP and WebSocket endpoints. Only fixture servers are advertised.
The proxy returns 502 for the initial stale port and forwards to the real Node
server after it starts. The test checks the frame document as well as the label.

On the original tree the mobile frame stayed on 3000 after 4166 began serving.
Replacing the minimum-port choice alone left a stale port after the socket
reconnected without a close event. Switching routes before runtime binding also
displayed the previous project's frame in this synthetic host.

The two viewport checks cover delayed startup, multiple responders, manual
selection, reorder on reload, a missed close, a delayed project binding and Stop.
An old saved index is ignored. Only a manual choice records a port number.
Without a preference, multiple viable ports require a choice in the address bar.
One pending endpoint retains its normal startup and error UI. Selection never
certifies a successful app render.

The previous badge could announce the first live port even when the frame
was waiting for a choice or displaying another server. Now it reads the
mounted selection without writing it. The proof checks its text, tooltip and
accessible name after manual changes, reorder, reconnect, project switch
and Stop. A separate component test covers conflicting split views.

The local proof uses Chromium at 390 and 1440 pixels. It omits the full IDE
stylesheet, authentication, cluster port enumeration and physical mobile devices.
The project binding check only concerns preview rendering. Runtime authorization
and port visibility rules remain the responsibility of the existing backend.
