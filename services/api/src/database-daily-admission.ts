import { z } from 'zod';
import { backupDelivery } from './backup-delivery.js';
import type { DailyAttemptJournal } from './daily-attempt-journal.js';
import { clusterName, onDemandBackupName, provenBackupName, type DatabaseProvisioner } from './database-provisioner.js';
import type { ApiStore, DatabaseInstanceRecord } from './store.js';

const inventory = z.object({
  complete: z.boolean().optional(),
  backups: z.array(
    z.object({
      cluster: z.string().min(1),
      name: z.string().min(1),
      createdAt: z.string().nullable(),
      stoppedAt: z.string().nullish(),
      phase: z.string().nullable(),
    }),
  ),
});

export function parseBackupInventory(value: unknown) {
  return inventory.safeParse(value).data;
}

const hour = 3600000;

export async function dailyAdmission(
  store: ApiStore,
  instance: DatabaseInstanceRecord,
  provisioner: DatabaseProvisioner,
  activity: ReturnType<typeof parseBackupInventory>,
  now: number,
  journal?: DailyAttemptJournal,
) {
  const cluster = clusterName(instance.projectId, instance.environment);

  const blocked = (reason: string, since?: number) => ({
    submitted: false as const,
    reason,
    cluster,
    blockedSeconds:
      since !== undefined && Number.isFinite(since) ? Math.max(0, Math.floor((now - since) / 1000)) : null,
  });

  if (!activity || (journal && activity.complete !== true)) {
    return blocked('BACKUP_INVENTORY_UNAVAILABLE');
  }

  const rows = activity.backups.filter((row) => row.cluster === cluster);
  const outstanding = rows.filter((row) => row.phase !== 'completed' && row.phase !== 'failed');

  if (outstanding.length) {
    return blocked('BACKUP_PENDING_OR_UNKNOWN', Math.min(...outstanding.map((row) => Date.parse(row.createdAt ?? ''))));
  }

  if (rows.some((row) => !Number.isFinite(Date.parse(row.createdAt ?? '')))) {
    return blocked('BACKUP_TIME_UNKNOWN');
  }

  // The primary schedule can also have just failed. Do not immediately pile on another request.
  const newest = rows.reduce<(typeof rows)[number] | undefined>(
    (last, row) => (!last || Date.parse(row.createdAt ?? '') > Date.parse(last.createdAt ?? '') ? row : last),
    undefined,
  );

  if (newest?.phase === 'failed') {
    const stopped = Date.parse(newest.stoppedAt ?? '');
    const start = Date.parse(newest.createdAt ?? '');

    if (!Number.isFinite(stopped) || stopped < start) {
      return blocked('BACKUP_FAILURE_TIME_UNKNOWN', start);
    }

    if (now - stopped < 6 * hour) {
      return blocked('BACKUP_RETRY_HELD', stopped);
    }
  }

  const snapshots = await store.listDatabaseSnapshots(instance.id);
  const autos = snapshots.filter((row) => row.kind === 'auto').sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const [latest] = autos;

  let retry: { id: string; attempt: number } | undefined;
  let legacyId: string | undefined;
  let completeId: string | undefined;

  if (latest) {
    const observed = journal && (await journal.observed(latest.id));
    const since = observed ? observed.claimedAt.getTime() : Date.parse(latest.createdAt);

    if (!Number.isFinite(since)) {
      return blocked('DAILY_ALREADY_RESERVED', since);
    }

    const find = (id: string) =>
      rows.find(
        (row) =>
          row.name === provenBackupName(instance.projectId, id, instance.environment) ||
          row.name === onDemandBackupName(instance.projectId, id, instance.environment),
      );

    const previous = find(latest.id);

    if (observed?.phase === 'REFUSED_BEFORE_INTENT' && !previous) {
      retry = { id: latest.id, attempt: observed.attempt };
    } else if (observed && observed.phase !== 'COMPLETED') {
      const name = provenBackupName(instance.projectId, latest.id, instance.environment);

      const status =
        observed.phase === 'INTENT' && previous?.name === name && previous.phase === 'completed'
          ? await provisioner.backupStatus({
              projectId: instance.projectId,
              environment: instance.environment,
              snapshotId: latest.id,
            })
          : undefined;

      if (!status?.found || !status.completed || status.phase?.toLowerCase() !== 'completed' || status.error) {
        return blocked('BACKUP_SUBMISSION_UNCONFIRMED', since);
      }

      completeId = latest.id;

      if (since >= Math.floor(now / (24 * hour)) * 24 * hour) {
        return blocked('DAILY_ALREADY_RESERVED', since);
      }
    } else if (since >= Math.floor(now / (24 * hour)) * 24 * hour) {
      return blocked('DAILY_ALREADY_RESERVED', since);
    } else if (journal && !observed) {
      if (
        !journal.completeLegacy ||
        previous?.name !== provenBackupName(instance.projectId, latest.id, instance.environment) ||
        previous.phase !== 'completed'
      )
        return blocked('BACKUP_SUBMISSION_UNCONFIRMED', since);
      legacyId = latest.id;
    } else if (!previous) {
      return blocked('BACKUP_SUBMISSION_UNCONFIRMED', since);
    }

    if (previous?.phase === 'failed') {
      // Allow one later daily attempt. A subsequent failure requires a newer completed backup.
      const prior = autos[1] && find(autos[1].id);
      const failedAt = Date.parse(previous.stoppedAt ?? '');

      if (!Number.isFinite(failedAt) || failedAt < Date.parse(previous.createdAt ?? '')) {
        return blocked('BACKUP_FAILURE_TIME_UNKNOWN', since);
      }

      if (
        now - failedAt < 6 * hour ||
        (prior?.phase === 'failed' &&
          !rows.some((row) => row.phase === 'completed' && Date.parse(row.createdAt ?? '') > failedAt))
      ) {
        return blocked('BACKUP_RETRY_HELD', failedAt);
      }
    }
  }

  const expectedDailySourceUid = await provisioner
    .dailyBackupSourceUid?.(instance.projectId, instance.organizationId, instance.environment)
    .catch(() => undefined);

  if (!expectedDailySourceUid) {
    return blocked('BACKUP_SOURCE_HEALTH_UNCONFIRMED');
  }

  // Compare the observed rows under the existing database-instance lock. No remote I/O inside that transaction.
  const ids = snapshots.map((row) => row.id);
  const expiresAt = new Date(now + Math.max(1, instance.retentionDays) * 24 * hour).toISOString();

  if (legacyId && journal?.completeLegacy) {
    const snapshotId = legacyId;
    await journal.completeLegacy(snapshotId, instance, expectedDailySourceUid, async () => {
      const status = await provisioner.backupStatus({
        projectId: instance.projectId,
        environment: instance.environment,
        snapshotId,
      });
      return status.found && status.completed && !status.error && status.phase?.toLowerCase() === 'completed';
    });
  }

  if (completeId && journal) {
    await journal.complete(completeId, instance, expectedDailySourceUid);
  }

  const claim = journal ? await journal.claim(instance, ids, expectedDailySourceUid, expiresAt, retry) : undefined;

  if (journal && (!claim?.id || !claim.ticket)) {
    return blocked('BACKUP_SUBMISSION_UNCONFIRMED', now);
  }

  const snapshot =
    claim ??
    (await store.createDatabaseSnapshot({
      databaseInstanceId: instance.id,
      kind: 'auto',
      expectedSnapshotIds: ids,
      expiresAt,
    }));
  const delivery = await backupDelivery(() =>
    provisioner.takeSnapshot({
      projectId: instance.projectId,
      snapshotId: snapshot.id,
      expectedDailySourceUid,
      ...(claim && { dailyTicket: claim.ticket }),
      environment: instance.environment,
    }),
  );

  if (delivery === 'submitted') {
    return { submitted: true as const };
  }

  if (delivery === 'health-refused-before-intent') {
    if (journal && claim) {
      await journal.refuse(claim.id, claim.ticket, instance);
    }

    return { ...blocked('DAILY_HEALTH_REFUSED_BEFORE_INTENT', now), snapshotId: snapshot.id };
  }

  const reason = delivery === 'paused' ? 'BACKUP_CREATION_PAUSED' : 'BACKUP_SUBMISSION_UNCONFIRMED';

  return { ...blocked(reason, now), snapshotId: snapshot.id };
}
