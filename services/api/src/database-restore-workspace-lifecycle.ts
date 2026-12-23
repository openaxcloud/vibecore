import { DatabaseRestoreError, type RestoreScope } from './database-restore-contract.js';
import { drainRegisteredWorkload, type ManagedWorkloadDrainDriver } from './database-restore-consumer-drain.js';
import type {
  ManagedConsumerScope,
  RegisteredRestoreConsumer,
  RestoreConsumerRegistry,
} from './database-restore-consumer-registry.js';

type PodObservation = {
  admissionGeneration: string;
  metadata: { uid?: string; labels?: Record<string, string> };
  state: 'running' | 'terminated' | 'unknown';
};
type FenceScope = RestoreScope & { bindingVersion: number; targetRef: string | null };
type StartFence = Awaited<ReturnType<ManagedWorkloadDrainDriver['excludeStarts']>>;

/** Trusted fixture boundary. Observation must pair the manager's admission generation with
 * the actual pod metadata. A fence must cover controller replacements until explicit release.
 * stop must enforce both the attempt and pod UID at the effect boundary.
 */
export interface WorkspaceLifecyclePort {
  observe(): Promise<PodObservation>;
  excludeStarts(
    uid: string,
    generation: string,
    podUid: string,
    scope: FenceScope,
  ): Promise<StartFence & { podUid: string; replacementsExcluded: boolean }>;
  stop(podUid: string, scope: RestoreScope): Promise<void>;
}

/** Process-local handle for one admitted start. Loss of this handle supplies no evidence of termination. */
export async function bindWorkspaceConsumer(
  registry: RestoreConsumerRegistry,
  scope: ManagedConsumerScope,
  admitted: RegisteredRestoreConsumer,
  lifecycle: WorkspaceLifecyclePort,
) {
  const owner = { ...scope };
  const row = { ...admitted };
  function matches(observation: PodObservation) {
    const labels = observation.metadata.labels;
    return (
      observation.admissionGeneration === row.generation &&
      labels?.['vibecore.ai/workspace-id'] === row.uid &&
      labels['vibecore.ai/org-id'] === owner.organizationId &&
      labels['vibecore.ai/project-id'] === owner.projectId
    );
  }
  const initial = await lifecycle.observe();
  const podUid = initial.metadata.uid;
  if (
    row.kind !== 'workload' ||
    row.instanceId !== owner.instanceId ||
    !podUid ||
    initial.state !== 'running' ||
    !matches(initial)
  )
    throw new DatabaseRestoreError('RESTORE_CONSUMER_HANDLE_MISMATCH');
  await registry.assertCanServe(owner, row);

  return {
    async drain(input: RestoreScope, frozen: RegisteredRestoreConsumer) {
      const attempt = { ...input };
      if (
        attempt.instanceId !== owner.instanceId ||
        attempt.projectId !== owner.projectId ||
        attempt.organizationId !== owner.organizationId ||
        attempt.environment !== owner.environment ||
        frozen.id !== row.id ||
        frozen.uid !== row.uid ||
        frozen.generation !== row.generation ||
        frozen.bindingVersion !== row.bindingVersion ||
        frozen.targetRef !== row.targetRef
      )
        throw new DatabaseRestoreError('RESTORE_CONSUMER_HANDLE_MISMATCH');
      await drainRegisteredWorkload(registry, attempt, frozen, {
        excludeStarts: async (uid, generation, scope) => {
          const fence = await lifecycle.excludeStarts(uid, generation, podUid, scope);
          if (fence.podUid !== podUid || fence.replacementsExcluded !== true)
            throw new DatabaseRestoreError('RESTORE_WORKLOAD_START_FENCE_UNCONFIRMED');
          return fence;
        },
        observe: async () => {
          const current = await lifecycle.observe();
          return current.metadata.uid === podUid && matches(current) ? current.state : 'unknown';
        },
        stop: (_uid, _generation, scope) => lifecycle.stop(podUid, scope),
      });
      // Public evidence only after the registry also confirms the full set and independent 0094 debt.
      // A retry after settlement re-observes the already terminated incarnation under its fence.
      const receipt = await registry.assertRegisteredConsumersDrained(attempt);
      return { ...receipt, podUid, consumerId: row.id };
    },
  };
}
