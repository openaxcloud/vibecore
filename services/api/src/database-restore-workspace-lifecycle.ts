import { drainRegisteredWorkload, type ManagedWorkloadDrainDriver } from './database-restore-consumer-drain.js';
import type {
  ManagedConsumerScope,
  RegisteredRestoreConsumer,
  RestoreConsumerRegistry,
} from './database-restore-consumer-registry.js';
import { DatabaseRestoreError, type RestoreScope } from './database-restore-contract.js';

type PodObservation = {
  admissionGeneration: string;
  metadata: { uid?: string; labels?: Record<string, string> };
  state: 'running' | 'terminated' | 'unknown';
};
type FenceScope = RestoreScope & { bindingVersion: number; targetRef: string | null };
type StartFence = Awaited<ReturnType<ManagedWorkloadDrainDriver['excludeStarts']>>;

/**
 * Trusted fixture boundary. Observation must pair the manager's admission generation with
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

function matches(observation: PodObservation, owner: ManagedConsumerScope, row: RegisteredRestoreConsumer) {
  const labels = observation.metadata.labels;
  return (
    observation.admissionGeneration === row.generation &&
    labels?.['vibecore.ai/workspace-id'] === row.uid &&
    labels['vibecore.ai/org-id'] === owner.organizationId &&
    labels['vibecore.ai/project-id'] === owner.projectId
  );
}

export async function bindWorkspaceConsumer(
  registry: RestoreConsumerRegistry,
  scope: ManagedConsumerScope,
  admitted: RegisteredRestoreConsumer,
  lifecycle: WorkspaceLifecyclePort,
) {
  const owner = { ...scope };
  const row = { ...admitted };
  const initial = await lifecycle.observe();
  const podUid = initial.metadata.uid;

  if (
    row.kind !== 'workload' ||
    row.instanceId !== owner.instanceId ||
    !podUid ||
    initial.state !== 'running' ||
    !matches(initial, owner, row)
  ) {
    throw new DatabaseRestoreError('RESTORE_CONSUMER_HANDLE_MISMATCH');
  }

  await registry.bindWorkspacePod(owner, row, podUid);
}

export async function drainWorkspaceConsumer(
  registry: RestoreConsumerRegistry,
  input: RestoreScope,
  consumer: RegisteredRestoreConsumer,
  lifecycle: WorkspaceLifecyclePort,
) {
  const attempt = { ...input };
  const frozen = { ...consumer };
  const podUid = await registry.readWorkspaceDrainPod(attempt, frozen);
  await drainRegisteredWorkload(
    registry,
    attempt,
    frozen,
    {
      excludeStarts: async (uid, generation, scope) => {
        const fence = await lifecycle.excludeStarts(uid, generation, podUid, scope);

        if (fence.podUid !== podUid || fence.replacementsExcluded !== true) {
          throw new DatabaseRestoreError('RESTORE_WORKLOAD_START_FENCE_UNCONFIRMED');
        }

        return fence;
      },
      observe: async () => {
        const current = await lifecycle.observe();
        return current.metadata.uid === podUid && matches(current, attempt, frozen) ? current.state : 'unknown';
      },
      stop: (_uid, _generation, scope) => lifecycle.stop(podUid, scope),
    },
    podUid,
  );

  /*
   * Public evidence only after the registry also confirms the full set and independent 0094 debt.
   * A retry after settlement re-observes the already terminated incarnation under its fence.
   */
  const receipt = await registry.assertRegisteredConsumersDrained(attempt);

  return { ...receipt, podUid, consumerId: frozen.id };
}
