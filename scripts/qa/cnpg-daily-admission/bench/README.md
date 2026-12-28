# Daily backup retries on the isolated bench

The API accepts an explicitly injected PrismaDailyAttemptJournal. The server entry point does not supply one. No environment switch, deployment or production migration installs this path. The ordinary worker and the ordinary authenticated maintenance endpoint are used unchanged by the bench.

The bench migration is up.sql. It creates the table, uniqueness constraints and three triggers in one transaction on a fresh schema. The earlier proposed.sql and transition.sql belong to the preceding experiment and are not prerequisites. The migration requires the bench session marker. No existing snapshots are enrolled.

Snapshot and claim commit together after the existing project/instance lock order, context, pause, restore and observed snapshot-set checks. An opaque UUID identifies that one committed attempt. Only a verified same-UID, explicitly unhealthy source at the provisioner's pre-intent check can mark that ticket refused. Incomplete inventory, unknown health, changed UID or a lost response leaves the attempt held. A later healthy cycle uses a compare-and-set on the refused attempt number, reusing the snapshot and extending its retention for the new submission. The attempt timestamp sets the daily cutoff.

The sole Prisma provenance creator sets the ticket transaction-locally. The database trigger checks it and moves the attempt to INTENT in the same transaction as the insert. The sender verifies this transition before the transaction commits. Legacy insertions for enrolled snapshots are refused. Retention skips enrolled unresolved rows individually. A positive terminal observation requires the original bound UID, the matching inventory name and the provisioner's verified terminal read. Only then may ordinary expiry remove the terminal snapshot and its attempt. A missing success receipt or a terminal provider failure is held for review.

To reproduce locally from the repository root with the existing installed lockfile, set PGLITE_DIST to the local dist directory of the installed @electric-sql/pglite 0.4.1. Invoke the following in a clean environment.

    env -i PATH="$PATH" node scripts/qa/cnpg-daily-admission/bench/contract.mjs "file://$PGLITE_DIST/index.js"
    env -i PATH="$PATH" node --import tsx scripts/qa/cnpg-daily-admission/bench/embedded.mjs "$PGLITE_DIST"

The second command applies the repository SQL migrations to PGlite with its vector extension, runs Prisma through an in-memory pg wire stream, and exercises the worker in child processes against a loopback Fastify server. Only manager resource observations and CREATE delivery are controlled. A single embedded backend cannot qualify native lock scheduling.

The two-session case in services/api/src/tests/database-backup-workflows.spec.ts is selected by the existing PostgreSQL restore CI protocol. It creates an isolated synthetic schema and uses two native connections. Its result is pending on the authorized PostgreSQL 16 bench.

Rollback stops the qualification sender and retains the schema, journal and triggers. down.sql locks the attempt table and rejects a populated journal. Do not roll back by clearing rows. An unresolved claim can also hold a parent cascade. Before any rollout, qualify project/instance deletion, terminal failure disposition, mixed-replica exclusion and the independent CNPG ScheduledBackup producer. This experiment supplies no authority for a production migration or any historical Backup.

## Mixed-replica retention

On this synthetic schema both generations share the snapshot insert and delete guards. Every automatic snapshot without a recorded completion holds its instance against a second automatic snapshot. This includes a legacy row created before provenance exists. It can be retained indefinitely. A legacy row receives no send ticket or assumed outcome. The qualification sender can record a separate positive completion for a prior-day snapshot only after complete inventory, a matching name, a verified terminal resource read, and a transaction rechecking the exact bound provenance, source UID and instance scope. Multiple older unresolved rows can require individual reconciliation. Schema rollback also refuses when only legacy automatic snapshots remain.

The script creates a fresh bench schema. It is not an upgrade of an installed earlier experiment. Any future cutover must coordinate all senders and retention jobs, install the common guards before resuming either version, and account for any legacy effects whose snapshot has already been removed. Those effects cannot be reconstructed from the absence of a snapshot. Rollback stops sending and keeps protection in place. Kubernetes ScheduledBackup, external producers, operator privileges and parent deletion lifecycles require independent qualification.
