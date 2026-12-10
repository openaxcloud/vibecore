import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Allowlisted metadata only: never include logs, env, messages or credentials. */
export type EvidencePod = {
  metadata: { name: string; namespace: string };
  spec?: { containers?: { name: string; image: string }[] };
  status?: {
    phase?: string;
    conditions?: { type: string; status: string; reason?: string; message?: string }[];
    containerStatuses?: ContainerEvidence[];
    initContainerStatuses?: ContainerEvidence[];
  };
};
type ContainerEvidence = {
  name: string;
  image: string;
  imageID: string;
  ready: boolean;
  restartCount: number;
  state?: { waiting?: { reason?: string }; terminated?: { reason?: string; exitCode: number; signal?: number } };
};

export function podEvidence(pod: EvidencePod) {
  const containers = (items: ContainerEvidence[] = []) =>
    items.map(({ name, image, imageID, ready, restartCount, state }) => ({
      name,
      image,
      imageID,
      ready,
      restartCount,
      waiting: state?.waiting ? { reason: state.waiting.reason } : undefined,
      terminated: state?.terminated
        ? {
            reason: state.terminated.reason,
            exitCode: state.terminated.exitCode,
            signal: state.terminated.signal,
          }
        : undefined,
    }));
  return {
    name: pod.metadata.name,
    namespace: pod.metadata.namespace,
    images: pod.spec?.containers?.map(({ name, image }) => ({ name, image })),
    phase: pod.status?.phase,
    conditions: pod.status?.conditions?.map(({ type, status, reason }) => ({ type, status, reason })),
    containers: containers(pod.status?.containerStatuses),
    initContainers: containers(pod.status?.initContainerStatuses),
  };
}

// Match scheduler reason phrases, never copy their variable details into evidence.
const schedulingReasons = [
  ['cpu', /\bInsufficient cpu\b/i],
  ['memory', /\bInsufficient memory\b/i],
  ['podLimit', /\bToo many pods\b/i],
  [
    'volume',
    /unbound immediate PersistentVolumeClaims|volume node affinity conflict|didn't find available persistent volumes to bind/i,
  ],
  [
    'affinity',
    /didn't match (?:Pod's node affinity\/selector|pod affinity rules|pod anti-affinity rules|existing pods anti-affinity rules)/i,
  ],
  ['taint', /had untolerated taint/i],
] as const;

export function summarizeWorkspaceScheduling(pods: EvidencePod[], namespace: string) {
  const categories = { cpu: 0, memory: 0, podLimit: 0, volume: 0, affinity: 0, taint: 0, unknown: 0 };
  let workspacePods = 0;
  let unschedulablePods = 0;
  for (const pod of pods) {
    if (pod.metadata.namespace !== namespace || !/^workspace-ws-[a-z0-9-]+$/.test(pod.metadata.name)) continue;
    workspacePods++;
    const condition = pod.status?.conditions?.find(
      (item) => item.type === 'PodScheduled' && item.status === 'False' && item.reason === 'Unschedulable',
    );
    if (!condition) continue;
    unschedulablePods++;
    const matches = schedulingReasons.filter(([, pattern]) => pattern.test(condition.message ?? ''));
    if (!matches.length) categories.unknown++;
    for (const [category] of matches) categories[category]++;
  }
  return { workspacePods, unschedulablePods, categories };
}

export function recordWorkspaceScheduling(directory: string, pods: EvidencePod[], namespace: string) {
  const receipt = JSON.stringify({ workspaceScheduling: summarizeWorkspaceScheduling(pods, namespace) });
  console.log(receipt);
  try {
    writeFileSync(join(directory, 'workspace-scheduling.json'), receipt);
  } catch {
    // Keep collecting the existing evidence when this optional file cannot be written.
  }
}
