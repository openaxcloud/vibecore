# GitHub Integration

## Capabilities

Persistent projects can use GitHub as an optional source of truth:

- import repository
- inspect Git status
- commit workspace changes
- push branch
- pull branch
- list branches
- create pull request

## API

- `POST /orgs/:orgId/projects/import/github`
- `GET /projects/:projectId/git/status`
- `POST /projects/:projectId/git/commit`
- `POST /projects/:projectId/git/push`
- `POST /projects/:projectId/git/pull`
- `GET /projects/:projectId/git/branches`
- `POST /projects/:projectId/git/pull-requests`

## Pull and reconnect

The CLI pull updates an existing IDE file manifest under the project lock. It publishes only paths changed between Git revisions. A repeated pull with no new revision leaves the manifest version unchanged.

A 409 `IDE_STATE_CONTENDED` means the checkout and editor could not be reconciled safely. This includes a secondary workspace that still depends on a shared project manifest. Refresh status and compare local changes with HEAD before retrying. If an editor save raced the network request, HEAD may already contain the fetched commit while the editor retains the concurrent edit. Do not automatically reset or force-push.

## Private push recovery

A 409 `GIT_PUSH_NON_FAST_FORWARD` identifies a push rejected because the remote branch has commits missing locally. Fetch the branch in an authorized Git client, compare the histories, integrate the missing commits and push again. The IDE never force-pushes or retries automatically. A lost acknowledgement remains unconfirmed. Check the remote tip before deciding whether to push again.

## Security

All Git operations require project access through backend RBAC. Repository URLs and branch names are stored as project metadata. OAuth tokens or installation tokens must be stored as encrypted secrets and must never be logged.

## Runtime flow

1. Import clones repository content into the persistent workspace.
2. The Bolt IDE edits files through the runtime adapter.
3. Autosave writes files to the active workspace volume.
4. Git status reflects workspace changes.
5. Commit and push use the configured GitHub credential.
6. Pull request creation records the resulting URL in project activity and audit logs.

## Mocking

The API uses a `GitProvider` interface. Tests use `MockGitProvider`, so Git behavior is covered without reaching GitHub.
