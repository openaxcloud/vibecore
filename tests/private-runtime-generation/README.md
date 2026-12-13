# Live prompt-to-preview trial

This standalone Chromium recipe requires an already authorized disposable private-runtime bench with real model access covered by an existing allocation, the web app and API on the recipe loopback ports, and the Kubernetes preview proxy. The operator supplies the recipe kubeconfig, PRIVATE_RUNTIME_RECIPE_ID and matching RUNTIME_API_E2E_NAMESPACE. The recipe never provisions the bench. Use a new disposable account and non-sensitive input.

Set VC_TRIAL_PROMPT to the actual input for this run. Choose a prompt with one observable button-driven transition and set VC_TRIAL_BUTTON, VC_TRIAL_BEFORE and VC_TRIAL_AFTER to its exact accessible button name and visible text before and after the click. No application or model response is supplied. Once model use is authorized, set VC_AUTHORIZED_LIVE_GENERATION=1 and run:

    pnpm exec playwright test --config tests/private-runtime-generation/playwright.config.ts

The test registers via the API, then submits the prompt through the product form. It inventories project paths immediately before forwarding the real chat request. It requires completed provider output, a newly emitted application source path persisted in that project, a running Kubernetes workspace, a serving process on the workspace preview port and the requested transition in the iframe. The trial uses the desktop English UI. Registration UI, reopening, publication and Internet availability require separate evidence.

Discovery and the parser contracts consume no model allocation. Only an executed live test can establish the user outcome.
