# CNPG daily backup admission

The authenticated maintenance endpoint requests one application snapshot per eligible instance per UTC day. Its response separates submitted requests, blocked or uncertain requests and verified successes. This task verifies no completed backups, so `snapshotted` stays zero. Check independent backup evidence, WAL continuity and a restore exercise before trusting recovery.

Deploy the workspace manager and k8s client first. Confirm all manager replicas support the authenticated inventory and can list Backup resources in project-databases. Then roll the API. Old API replicas still create unguarded requests, including after rollback. Avoid overlapping maintenance executions on mixed versions. No schema change is required.

The manager lists the namespace once per sweep. An unavailable, malformed or partial list blocks automatic requests. Each cluster waits for every outstanding or unknown Backup, including scheduled and legacy objects. A failed latest request requires a reliable stop time and at least six hours before the next daily opportunity. Two consecutive retained automatic failures require a newer completed Backup before retry. This budget uses retained rows and objects, and is not permanent after retention. No timer forces a retry. The primary ScheduledBackup and manual requests remain independent.

The existing project and instance locks serialize competing reservations. A changed snapshot set aborts the losing transaction. Remote calls occur after commit. A missing last automatic Backup blocks subsequent automatic requests while the reservation is retained. Investigate the intent and actual object before intervention. No write is replayed. The database lock cannot serialize the independent CNPG scheduler or an external request arriving after the inventory read.

Alert on `database.daily_backup.blocked` by cluster and reason. `blockedSeconds` measures age from object creation, reservation or recorded failure as applicable. Null means unknown. Check `database.daily_backup.instances_unavailable` separately. A failed teardown reports the affected resource kinds after the existing attempts. No additional deletions occur.

## Offline schedule review

Use two complete, unfiltered JSON lists exported from the same cluster and namespace by an authorized operator. Keep exports local.

```sh
jq -n --slurpfile c clusters.json --slurpfile s schedules.json '{clusters:$c[0], schedules:$s[0]}' | node scripts/cnpg-schedule-audit.mjs
```

The report matches names only. Repeat on fresh inventories, check cluster UIDs, ownership, provisioning and teardown records and confirm the intended recovery policy. An unmatched name is only a review candidate. Filtered exports or changes between reads can give false positives. The script has no Kubernetes client and performs no cleanup. This guard does not repair the archive, clear the existing backlog or stop retries by the controller.
