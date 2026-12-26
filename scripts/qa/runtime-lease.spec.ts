import { createHash } from 'node:crypto';
import { expect, test } from 'vitest';
import { beginLease } from './runtime-lease.js';

const ns = 'vc-private-0123456789abcdef';
const id = 'ws-' + createHash('sha256').update('project:user').digest('hex').slice(0, 16);
const owner = { organization: { id: 'org' }, user: { id: 'user' }, token: 'PRIVATE' };
function fixture() {
  const node = ns + '-control-plane';
  const pod = {
    metadata: { namespace: ns, name: 'workspace-' + id, uid: 'original', labels: {
      'app.kubernetes.io/name': 'vibecore-workspace', 'vibecore.ai/workspace-id': id,
      'vibecore.ai/project-id': 'project', 'vibecore.ai/org-id': 'org',
    } },
    spec: { nodeName: node, containers: [{ name: 'workspace-agent', image: 'vc-private-agent:' + ns, resources: { requests: { cpu: '250m' } } }] },
    status: { phase: 'Running' },
  };
  const state = {
    pod, pods: [] as typeof pod[], stops: [] as string[], drained: false, stuck: false, reads: 0,
    nodes: [{ metadata: { name: node }, status: { allocatable: { cpu: '1' }, conditions: [{ type: 'Ready', status: 'True' }] } }],
    snapshot() { return { pods: state.pods, nodes: state.nodes }; },
    async stop(key: string) { state.stops.push(key); },
    async stopped() { return state.drained; },
    async wait() {
      if (++state.reads === 2 && !state.stuck) {
        state.pods = state.pods.filter(p => p.metadata.uid !== 'original');
        state.drained = true;
      }
    },
  };
  return state;
}

test('release only this synthetic registration, await stopped AND pod disappearance', async () => {
  const s = fixture();
  const other = structuredClone(s.pod);
  Object.assign(other.metadata, { uid: 'foreign', name: 'workspace-ws-foreign' });
  other.metadata.labels['vibecore.ai/org-id'] = 'other';
  s.pods.push(other);
  const finish = beginLease(ns, owner, s);
  s.pods.push(s.pod);
  expect(s.stops).toEqual([]);
  await finish();
  expect(s.stops).toEqual([id]);
  expect(s.drained).toBe(true);
  expect(s.pods).toEqual([other]);
});
test.each(['foreign-project', 'wrong-image', 'wrong-id', 'replaced'])('reject %s without stop', async reason => {
  const s = fixture();
  const finish = beginLease(ns, owner, s);
  s.pods.push(s.pod);
  if (reason === 'foreign-project') s.pod.metadata.labels['vibecore.ai/project-id'] = 'different';
  if (reason === 'wrong-image') s.pod.spec.containers[0].image = 'other';
  if (reason === 'wrong-id') s.pod.metadata.labels['vibecore.ai/workspace-id'] = 'other';
  if (reason === 'replaced') {
    let n = 0;
    s.snapshot = () => ({ nodes: s.nodes, pods: [{ ...s.pod, metadata: { ...s.pod.metadata, uid: String(++n) } }] });
  }
  await expect(finish()).rejects.toThrow();
  expect(s.stops).toEqual([]);
});
test('reject a preexisting owner and a node without CPU before provisioning', () => {
  const s = fixture();
  s.pods.push(s.pod);
  expect(() => beginLease(ns, owner, s)).toThrow();
  s.pod.metadata.labels['vibecore.ai/org-id'] = 'other';
  s.pod.spec.containers[0].resources.requests.cpu = '990m';
  expect(() => beginLease(ns, owner, s)).toThrow(/capacity/);
  expect(s.stops).toEqual([]);
});
test('failed cleanup reports the incident without issuing a second stop', async () => {
  const s = fixture();
  const finish = beginLease(ns, owner, s);
  s.pods.push(s.pod);
  s.stuck = true;
  await expect(finish()).rejects.toThrow(/drain/);
  expect(s.stops).toEqual([id]);
});

test('account for already allocated CPU during kubelet reporting and reject unknown nodes', () => {
  const s = fixture();
  s.pod.metadata.labels['vibecore.ai/org-id'] = 'different';
  Object.assign(s.pod.status, { containerStatuses: [{ name: 'workspace-agent', allocatedResources: { cpu: '800m' } }] });
  s.pods.push(s.pod);
  expect(() => beginLease(ns, owner, s)).toThrow(/capacity/);
  s.nodes[0].metadata.name = 'another-node';
  expect(() => beginLease(ns, owner, s)).toThrow(/ownership/);
});

test('a stop refusal is propagated without force or retry', async () => {
  const s = fixture();
  const finish = beginLease(ns, owner, s);
  s.pods.push(s.pod);
  s.stop = async key => { s.stops.push(key); throw new Error('denied'); };
  await expect(finish()).rejects.toThrow('denied');
  expect(s.stops).toEqual([id]);
});

test('pod absence alone is not terminal status', async () => {
  const s = fixture();
  const finish = beginLease(ns, owner, s);
  s.pods.push(s.pod);
  s.stopped = async () => false;
  await expect(finish()).rejects.toThrow(/drain/);
  expect(s.stops).toEqual([id]);
});

test('wait through the normal terminating phase after this stop', async () => {
  const s = fixture();
  const finish = beginLease(ns, owner, s);
  s.pods.push(s.pod);
  s.stop = async key => {
    s.stops.push(key);
    Object.assign(s.pod.metadata, { deletionTimestamp: '2026-12-26T00:00:00Z' });
  };
  await finish();
  expect(s.stops).toEqual([id]);
  expect(s.drained).toBe(true);
});

test('eight sequential 375m attempts fit two cores only when the previous attempt drains', async () => {
  const s = fixture();
  s.nodes[0].status.allocatable.cpu = '2';
  s.pod.spec.containers[0].resources.requests.cpu = '375m';
  for (let n = 0; n < 8; n++) {
    const finish = beginLease(ns, owner, s);
    s.reads = 0;
    s.drained = false;
    s.pods.push(s.pod);
    expect(await finish()).toEqual({ stopped: 1, beforeMilliCPU: 2000, afterMilliCPU: 2000 });
    expect(s.pods).toHaveLength(0);
  }
  expect(s.stops).toHaveLength(8);
  for (let n = 0; n < 5; n++) {
    const busy = structuredClone(s.pod);
    busy.metadata.labels['vibecore.ai/org-id'] = 'other-' + n;
    busy.metadata.uid = 'other-' + n;
    busy.metadata.name = 'workspace-ws-other-' + n;
    s.pods.push(busy);
  }
  expect(() => beginLease(ns, owner, s)).toThrow(/capacity/);
  expect(s.stops).toHaveLength(8);
});
