import { createHmac } from 'node:crypto';
import { summarizeWorkspaceScheduling, type EvidencePod } from './evidence.js';

function check(value: unknown): asserts value {
  if (!value) {
    throw new Error('unknown CPU request');
  }
}

function cpu(value: string | undefined) {
  if (value == null) {
    return 0;
  }

  const match = /^(\d+)(m|(?:\.\d{1,3})?)$/.exec(value);
  check(match);

  const n = match[2] === 'm' ? Number(match[1]) : Number(match[1]) * 1000 + Number(match[2].slice(1).padEnd(3, '0'));
  check(Number.isSafeInteger(n));

  return n;
}

type Container = { resources?: { requests?: { cpu?: string } }; restartPolicy?: string };
type Pod = Omit<EvidencePod, 'spec'> & {
  metadata: { uid?: string; deletionTimestamp?: string };
  spec?: {
    containers?: (Container & { name: string; image: string })[];
    initContainers?: Container[];
    resources?: unknown;
    overhead?: { cpu?: string };
  };
};

export function opaqueWorkspace(salt: string, key: string) {
  return createHmac('sha256', salt).update(key).digest('hex');
}

export function matchFailure(pods: Pod[], namespace: string, salt: string, tag: string, priorUid?: string) {
  const matches = pods.filter(
    (p) =>
      p.metadata.namespace === namespace &&
      /^workspace-ws-[a-z0-9-]+$/.test(p.metadata.name) &&
      opaqueWorkspace(salt, p.metadata.name.slice('workspace-'.length)) === tag,
  );

  const pod = matches.length === 1 ? matches[0] : undefined;
  const conditions = pod?.status?.conditions?.filter((c) => c.type === 'PodScheduled');
  const condition = conditions?.length === 1 ? conditions[0] : undefined;
  const uid = pod?.metadata.uid;

  const scheduling =
    condition?.status === 'True'
      ? 'scheduled'
      : condition?.status === 'False' && condition.reason === 'Unschedulable'
        ? 'unschedulable'
        : 'unknown';
  const categories =
    scheduling === 'unschedulable' && pod
      ? Object.entries(summarizeWorkspaceScheduling([pod], namespace).categories)
          .filter(([, count]) => count > 0)
          .map(([key]) => key)
      : ['unknown'];
  const previous = priorUid
    ? pods.filter((p) => p.metadata.namespace === namespace && p.metadata.uid === priorUid)
    : [];

  const relation = !priorUid || !uid ? 'unknown' : priorUid === uid ? 'same-pod' : 'different-pod';

  let requestedMilliCPU: number | null = null;

  try {
    const spec = pod?.spec;

    const resize = pod?.status as
      | { resize?: unknown; containerStatuses?: { allocatedResources?: unknown; resources?: unknown }[] }
      | undefined;
    check(
      spec?.containers?.length &&
        !spec.resources &&
        !spec.initContainers?.some((c) => c.restartPolicy === 'Always') &&
        !resize?.resize &&
        !resize?.containerStatuses?.some((c) => c.allocatedResources || c.resources),
    );

    const request = (c: Container) => cpu(c.resources?.requests?.cpu);

    const n =
      Math.max(
        spec.containers.reduce((sum, c) => sum + request(c), 0),
        ...(spec.initContainers ?? []).map(request),
      ) + cpu(spec.overhead?.cpu);

    if (Number.isSafeInteger(n)) {
      requestedMilliCPU = n;
    }
  } catch {
    /* Unsupported resource accounting stays unknown. */
  }

  return {
    uid,
    receipt: {
      scheduling,
      categories,
      requestedMilliCPU,
      relation,
      priorPodPresent: priorUid ? previous.length === 1 : null,
    },
  };
}

export function isFreshFailure(value: unknown, now: number) {
  if (!value || typeof value !== 'object') {
    return false;
  }

  const { at, tag } = value as { at?: number; tag?: string };

  return (
    typeof at === 'number' &&
    Number.isSafeInteger(at) &&
    at <= now &&
    now - at <= 2000 &&
    typeof tag === 'string' &&
    /^[a-f0-9]{64}$/.test(tag)
  );
}
