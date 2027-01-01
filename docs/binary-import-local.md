# Remote binary import check

Run from the repository root with workspace dependencies installed and Git history through the parent of #1228 available.

```sh
pnpm exec vitest run --config vitest.binary.config.ts
BINARY_LEGACY=1 pnpm exec vitest run --config vitest.binary.config.ts
```

The first run checks the current checkout. The second loads only the API and agent app modules from 4ffbae9df77e467d1b91be5d4ecca6f463ccc44d. Both use the current client. The API, workspace manager and agent listen on ephemeral loopback ports. Fixture identities and project metadata live in TestApiStore, manager metadata in a temporary JSON store. Infrastructure calls fail the check.

FilesStore hands each Uint8Array to the remote adapter as base64 via exclusive creation. The agent opens the destination with wx. A collision must return 409 and preserve the original disk bytes. An anonymous read or create must return 401. Explicit writeFile saves retain their update semantics.

The check compares the original payload with the agent's disk file and the real Node Blob produced by downloadFile. It covers UTF-8 BOM, embedded NUL, invalid UTF-8 and an empty file. The legacy run requires refusal of text responses, including the BOM case. The anchor and document are test doubles. Browser download completion, Kubernetes, PostgreSQL, WebContainer exclusivity and production are outside this check.

Current mode also verifies that binary imports respect the checkpoint barrier, preserve existing manifest paths and disk files, publish a single winner for concurrent creates, and enforce the default 2 MiB decoded limit. Legacy mode skips the new server checks. Tests use the in-process project queue. They do not exercise cross-replica locks or establish atomicity between disk and manifest. A persistence failure after agent acknowledgement remains unconfirmed and must never trigger automatic deletion or overwrite.
