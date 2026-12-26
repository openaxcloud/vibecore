import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { assertRecipeClusterName, assertRecipeKubeconfig } from '../private-runtime-recipe/checks.js';
import { cpu, effectiveCpu, type Pod } from '../private-runtime-recipe/failure-scheduling.js';

type Owner = { organization: { id: string }; user: { id: string }; token: string };
type NodeInfo = {
  metadata: { name: string };
  spec?: { unschedulable?: boolean };
  status: { allocatable: { cpu: string }; conditions: { type: string; status: string }[] };
};
type Runtime = {
  snapshot(): { nodes: NodeInfo[]; pods: Pod[] };
  stop(id: string): Promise<void>;
  stopped(id: string): Promise<boolean>;
  wait(): Promise<void>;
};

function requireSafe(ok: unknown, reason = 'ownership'): asserts ok {
  if (!ok) throw new Error('private runtime: ' + reason);
}

// The one kind node must have room for the starter request (1500m / 4) or its larger observed request. Count pending
// requests too. Never infer available CPU from utilisation or an empty pod list.
// Kubernetes 1.34 may report resources even without a resize. Count the
// largest declared/allocated request per container; refuse unknown transitions.
function requestCpu(pod: Pod) {
  type Status = { name: string; resources?: { requests?: { cpu?: string } }; allocatedResources?: { cpu?: string } };
  const statuses = (pod.status?.containerStatuses ?? []) as Status[];
  const containers = pod.spec?.containers;
  if (!containers || !pod.status || !pod.spec) return null;
  if (statuses.some(s => !containers.some(c => c.name === s.name))) return null;
  const adjusted = containers.map(c => {
    const reported = statuses.filter(s => s.name === c.name);
    const n = Math.max(cpu(c.resources?.requests?.cpu),
      ...reported.flatMap(s => [cpu(s.resources?.requests?.cpu), cpu(s.allocatedResources?.cpu)]));
    return { ...c, resources: { requests: { cpu: n + 'm' } } };
  });
  return effectiveCpu({ ...pod, spec: { ...pod.spec, containers: adjusted },
    status: { ...pod.status, containerStatuses: [] } });
}

function capacity(ns: string, { nodes, pods }: ReturnType<Runtime['snapshot']>, minimum = 375) {
  const [node] = nodes;
  requireSafe(nodes.length === 1 && node.metadata.name === ns + '-control-plane');
  requireSafe(!node.spec?.unschedulable && node.status.conditions.some(c => c.type === 'Ready' && c.status === 'True'));
  let free = cpu(node.status.allocatable.cpu);
  for (const pod of pods) {
    requireSafe(pod.status?.phase);
    if (['Failed', 'Succeeded'].includes(pod.status.phase)) continue;
    requireSafe(!pod.spec?.nodeName || pod.spec.nodeName === node.metadata.name);
    const request = requestCpu(pod);
    requireSafe(request !== null, 'unknown CPU capacity');
    free -= request;
  }
  requireSafe(free >= minimum, 'insufficient CPU capacity');
  return free;
}

// Only a freshly registered, single-use test organization can acquire a lease.
// Recompute the API's runtimeWorkspaceId; no namespace-wide stop or delete.
export function beginLease(ns: string, owner: Owner, runtime: Runtime) {
  assertRecipeClusterName(ns);
  requireSafe(owner.user?.id && owner.organization?.id && owner.token);
  const mine = (pod: Pod) => pod.metadata.namespace === ns &&
    (pod.metadata.name.startsWith('workspace-ws-') || pod.metadata.labels?.['app.kubernetes.io/name'] === 'vibecore-workspace') &&
    pod.metadata.labels?.['vibecore.ai/org-id'] === owner.organization.id;
  const initial = runtime.snapshot();
  requireSafe(!initial.pods.some(mine));
  const beforeMilliCPU = capacity(ns, initial);

  function owned(draining = false) {
    return runtime.snapshot().pods.filter(mine).map(pod => {
      const labels = pod.metadata.labels!;
      const project = labels['vibecore.ai/project-id'];
      const id = 'ws-' + createHash('sha256').update(project + ':' + owner.user.id).digest('hex').slice(0, 16);
      const uid = pod.metadata.uid;
      const containers = pod.spec?.containers;
      requireSafe(project && uid && (draining || !pod.metadata.deletionTimestamp) &&
        labels['app.kubernetes.io/name'] === 'vibecore-workspace' &&
        labels['vibecore.ai/workspace-id'] === id && pod.metadata.name === 'workspace-' + id &&
        containers?.length === 1 && containers[0].name === 'workspace-agent' &&
        containers[0].image === 'vc-private-agent:' + ns);
      const request = requestCpu(pod);
      requireSafe(request !== null, 'unknown CPU capacity');
      return { id, uid, request, terminating: !!pod.metadata.deletionTimestamp };
    });
  }

  return async () => {
    const targets = owned();
    for (const { id, uid } of targets) {
      requireSafe(owned(true).some(p => p.id === id && p.uid === uid && !p.terminating));
      await runtime.stop(id);
    }
    for (let i = 0; i < 15; i++) {
      const remaining = owned(true);
      requireSafe(remaining.every(p => targets.some(t => t.uid === p.uid && t.id === p.id)));
      if (!remaining.length && (await Promise.all(targets.map(t => runtime.stopped(t.id)))).every(Boolean)) {
        const end = runtime.snapshot();
        requireSafe(!end.pods.some(mine));
        const afterMilliCPU = capacity(ns, end, Math.max(375, ...targets.map(t => t.request)));
        return { stopped: targets.length, beforeMilliCPU, afterMilliCPU };
      }
      await runtime.wait();
    }
    throw new Error('private runtime: workspace drain not confirmed');
  };
}

const api = 'http://127.0.0.1:3001';
function localRuntime(ns: string, owner: Owner): Runtime {
  const env = process.env;
  requireSafe(env.GITHUB_EVENT_NAME === 'schedule' && env.GITHUB_REF === 'refs/heads/main' &&
    env.GITHUB_WORKFLOW_REF === 'openaxcloud/vibecore/.github/workflows/e2e-runtime.yml@refs/heads/main' &&
    env.GITHUB_ACTIONS === 'true' && env.RUNNER_ENVIRONMENT === 'github-hosted' &&
    env.RUNNER_OS === 'Linux' && env.RUNNER_TEMP && env.RUNTIME_E2E_BROWSER_PREFLIGHT === '1' &&
    env.RUNTIME_API_E2E_PRIVATE_RECIPE === '1' && env.RUNTIME_API_E2E_NAMESPACE === ns &&
    env.RUNTIME_API_E2E_API_URL === api && env.DOCKER_HOST === 'unix:///var/run/docker.sock');
  assertRecipeClusterName(ns);
  const state = JSON.parse(readFileSync(join(env.RUNNER_TEMP, 'vibecore-private-runtime-state.json'), 'utf8'));
  requireSafe(state.name === ns && dirname(state.directory) === env.RUNNER_TEMP &&
    state.directory.startsWith(join(env.RUNNER_TEMP, 'vc-private-')) &&
    state.kubeconfig === join(state.directory, 'kubeconfig') && env.KUBECONFIG === state.kubeconfig);
  const exec = (cmd: string, args: string[]) => execFileSync(cmd, args, {
    timeout: 4000, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
  const kube = (...args: string[]) => JSON.parse(exec('kubectl', ['--kubeconfig', state.kubeconfig, ...args, '-o', 'json']));
  assertRecipeKubeconfig(kube('config', 'view'), ns);
  const node = ns + '-control-plane';
  requireSafe(exec('docker', ['inspect', '--format', '{{ index .Config.Labels "io.x-k8s.kind.cluster" }}', node]).trim() === ns);
  const get = (...args: string[]) => kube('--context', 'kind-' + ns, 'get', ...args, '--request-timeout=3s').items;
  const call = (id: string, action: 'status' | 'stop') => fetch(api + '/api/runtime/workspaces/' + id + '/' + action, {
    method: action === 'stop' ? 'POST' : 'GET',
    redirect: 'error', signal: AbortSignal.timeout(5000),
    headers: { authorization: 'Bearer ' + owner.token },
  });
  return {
    snapshot: () => ({ nodes: get('nodes'), pods: get('pods', '-A') }),
    async stop(id) { requireSafe((await call(id, 'stop')).status === 204, 'stop failed'); },
    async stopped(id) {
      const response = await call(id, 'status');
      requireSafe(response.status === 200, 'status unavailable');
      const body = await response.json() as { id?: string; runtimeMode?: string; status?: string };
      return body.id === id && body.runtimeMode === 'remote-kubernetes' && body.status === 'stopped';
    },
    wait: () => pause(750),
  };
}

export function registrationLease(response: { url(): string; status(): number }, payload: unknown) {
  if (process.env.VC_PRIVATE_SCENARIO_LEASE !== '1') return;
  requireSafe(response.status() === 201 && response.url() === api + '/auth/register');
  const ns = process.env.PRIVATE_RUNTIME_RECIPE_ID!;
  const owner = payload as Owner;
  try {
    const release = beginLease(ns, owner, localRuntime(ns, owner));
    return async () => {
      let result;
      try {
        result = await release();
      } catch {
        throw new Error('private runtime: cleanup or capacity check failed');
      }
      // Only aggregate evidence. Never persist the registration, labels or identifiers.
      mkdirSync('runtime-diagnostics', { recursive: true });
      writeFileSync('runtime-diagnostics/lease-' + randomUUID() + '.json', JSON.stringify(result), { flag: 'wx' });
    };
  } catch {
    throw new Error('private runtime: isolated ownership or CPU preflight failed');
  }
}
