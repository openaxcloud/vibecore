import type { DatabaseProvisioner } from './database-provisioner.js';
import type { DatabaseInstanceRecord, DatabaseSnapshotRecord } from './store.js';

/*
 * Only the existing provenance-checked status reader may attribute a phase.
 * No verified restore catalogue or durable retry-event feed exists yet.
 */
export async function backupCatalog(
  snapshots: DatabaseSnapshotRecord[],
  instance: DatabaseInstanceRecord,
  provider: DatabaseProvisioner,
  summary = false,
) {
  const phases = new Map<string, string>();

  if (!summary && provider.active && instance.status === 'ACTIVE' && !instance.activeTargetRef) {
    const reads = snapshots.slice(0, 4).map(async ({ id }) => {
      const status = await provider
        .backupStatus({
          projectId: instance.projectId,
          environment: instance.environment,
          snapshotId: id,
        })
        .catch(() => undefined);

      if (!status?.found) {
        return;
      }

      if (status.phase === 'failed') {
        phases.set(id, 'failed');
      } else if (status.error) {
        return;
      } else if (status.phase === 'pending') {
        phases.set(id, 'pending');
      } else if (status.phase === 'running' || status.phase === 'started') {
        phases.set(id, 'running');
      } else if (status.phase === 'completed' && status.completed) {
        phases.set(id, 'reported_complete');
      }
    });

    let timer: ReturnType<typeof setTimeout> | undefined;

    try {
      await Promise.race([
        Promise.allSettled(reads),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, 2500);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  return snapshots.map((snapshot) => ({
    ...snapshot,
    backupPhase: phases.get(snapshot.id) ?? 'unknown',
    retryEvents: null,
    restoreManifestVerified: false,
  }));
}
