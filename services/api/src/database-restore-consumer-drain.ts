import { DatabaseRestoreError, type RestoreScope } from './database-restore-contract.js';
import type { RegisteredRestoreConsumer, RestoreConsumerRegistry } from './database-restore-consumer-registry.js';

export interface ManagedWorkloadDrainDriver {
  /** Required even for an already terminated UID: also exclude late starts. */
  excludeStarts(
    uid: string,
    generation: string,
    scope: RestoreScope & { bindingVersion: number; targetRef: string | null },
  ): Promise<
    RestoreScope & {
      uid: string;
      generation: string;
      attemptToken: string;
      bindingVersion: number;
      targetRef: string | null;
      startsExcluded: true;
    }
  >;
  /** Observe this immutable UID/generation, not merely a reused workload name. */
  observe(uid: string, generation: string): Promise<'running' | 'terminated' | 'unknown'>;
  /** Implementation must fence attemptToken at the external effect boundary.
   * Registry preflight alone cannot exclude a worker after crash/takeover. */
  stop(uid: string, generation: string, scope: RestoreScope): Promise<void>;
}

export async function drainRegisteredWorkload(
  registry: RestoreConsumerRegistry,
  scope: RestoreScope,
  row: RegisteredRestoreConsumer,
  driver: ManagedWorkloadDrainDriver,
  observedPodUid?: string,
) {
  scope = { ...scope };
  row = { ...row };
  if (
    row.kind !== 'workload' ||
    row.instanceId !== scope.instanceId ||
    row.drainRestoreId !== scope.operationId ||
    row.drainAttemptToken !== scope.attemptToken
  )
    throw new DatabaseRestoreError('RESTORE_CONSUMER_DRAIN_MISMATCH');
  await registry.assertDrainRequested(scope, row);
  const fence = await driver.excludeStarts(row.uid, row.generation, {
    ...scope,
    bindingVersion: row.bindingVersion,
    targetRef: row.targetRef,
  });
  if (
    fence.uid !== row.uid ||
    fence.generation !== row.generation ||
    fence.attemptToken !== scope.attemptToken ||
    fence.operationId !== scope.operationId ||
    fence.instanceId !== scope.instanceId ||
    fence.projectId !== scope.projectId ||
    fence.organizationId !== scope.organizationId ||
    fence.environment !== scope.environment ||
    fence.bindingVersion !== row.bindingVersion ||
    fence.targetRef !== row.targetRef ||
    fence.startsExcluded !== true
  )
    throw new DatabaseRestoreError('RESTORE_WORKLOAD_START_FENCE_UNCONFIRMED');
  const before = await driver.observe(row.uid, row.generation);
  if (before === 'unknown') throw new DatabaseRestoreError('RESTORE_WORKLOAD_STOP_UNCONFIRMED');
  if (before === 'running') await driver.stop(row.uid, row.generation, { ...scope });
  if ((await driver.observe(row.uid, row.generation)) !== 'terminated')
    throw new DatabaseRestoreError('RESTORE_WORKLOAD_STOP_UNCONFIRMED');

  await registry.confirmDrained(scope, row, observedPodUid);
}
