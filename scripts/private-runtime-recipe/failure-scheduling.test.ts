import assert from 'node:assert/strict';
import { test } from 'vitest';
import { matchFailure, opaqueWorkspace, isFreshFailure } from './failure-scheduling.js';

const ns = 'private',
  salt = 'private-salt';

function pod(key: string, uid: string, status: string, message: string) {
  return {
    metadata: { name: 'workspace-' + key, namespace: ns, uid },
    spec: { containers: [{ name: 'agent', image: 'private', resources: { requests: { cpu: '250m' } } }] },
    status: { conditions: [{ type: 'PodScheduled', status, reason: 'Unschedulable', message }] },
  };
}
test('join only the expected workspace and keep retry identity private', () => {
  const old = pod('ws-private-a', 'private-uid-a', 'False', 'Insufficient cpu PRIVATE');
  const current = pod('ws-private-b', 'private-uid-b', 'False', 'Insufficient memory PRIVATE');
  const first = matchFailure([current, old], ns, salt, opaqueWorkspace(salt, 'ws-private-a'));
  assert.deepEqual(first.receipt.categories, ['cpu']);

  const retry = matchFailure([old, current], ns, salt, opaqueWorkspace(salt, 'ws-private-b'), first.uid);
  assert.deepEqual(retry.receipt, {
    scheduling: 'unschedulable',
    categories: ['memory'],
    relation: 'different-pod',
    priorPodPresent: true,
    requestedMilliCPU: 250,
  });
  assert.equal(
    matchFailure([current], ns, salt, opaqueWorkspace(salt, 'ws-private-b'), first.uid).receipt.priorPodPresent,
    false,
  );
  assert.equal(
    matchFailure([old, old, current], ns, salt, opaqueWorkspace(salt, 'ws-private-b'), first.uid).receipt
      .priorPodPresent,
    null,
  );
  assert.doesNotMatch(JSON.stringify(retry.receipt), /private/i);
  assert.equal(
    matchFailure([old], ns, salt, opaqueWorkspace(salt, 'ws-private-a'), first.uid).receipt.relation,
    'same-pod',
  );
});
test('missing, duplicated, foreign and stale observations remain unknown', () => {
  const key = 'ws-private',
    tag = opaqueWorkspace(salt, key),
    p = pod(key, 'private', 'False', 'PRIVATE');

  for (const pods of [[], [p, p], [{ ...p, metadata: { ...p.metadata, namespace: 'other' } }]]) {
    assert.equal(matchFailure(pods, ns, salt, tag).receipt.scheduling, 'unknown');
  }
  assert.deepEqual(matchFailure([p], ns, salt, tag).receipt.categories, ['unknown']);
  assert.equal(isFreshFailure({ at: 2000, tag }, 4000), true);
  assert.equal(isFreshFailure({ at: 2000, tag }, 4001), false);
  assert.equal(isFreshFailure({ at: 2000, tag }, 1999), false);
});

test('worker writes only a private join tag for the failed workspace actually displayed', async () => {
  const { observeWorkspaceStartup } = await import('../../tests/e2e/helpers/workspace-startup-evidence.js');
  const { mkdtemp, readFile, rm } = await import('node:fs/promises');
  const events = await import('node:events');
  const root = await mkdtemp('/tmp/worker-failure-');
  const parent = await mkdtemp(root + '/vc-private-');
  const dir = await mkdtemp(parent + '/failure-');

  const options = {
    RUNNER_TEMP: root,
    VC_FAILURE_DIAGNOSTIC: '1',
    GITHUB_ACTIONS: 'true',
    RUNNER_ENVIRONMENT: 'github-hosted',
    RUNNER_OS: 'Linux',
    GITHUB_EVENT_NAME: 'schedule',
    GITHUB_REF: 'refs/heads/main',
    GITHUB_WORKFLOW_REF: 'openaxcloud/vibecore/.github/workflows/e2e-runtime.yml@refs/heads/main',
  };

  const previous = { ...process.env };
  Object.assign(process.env, options);

  const page = Object.assign(new events.EventEmitter(), {
    url: () => 'http://127.0.0.1:5173',
    mainFrame: () => page,
    locator: () => ({
      evaluateAll: (fn: (nodes: unknown[]) => unknown) =>
        fn([
          {
            getAttribute: () => 'ws-private-target',
            querySelector: () => ({ textContent: 'error' }),
          },
        ]),
    }),
  });

  const salt = 'c'.repeat(64);
  process.env.VC_FAILURE_DIR = dir;
  process.env.VC_FAILURE_SALT = salt;

  const stop = observeWorkspaceStartup(page as never, 1, 'http://127.0.0.1:3001', dir);

  const response = (id: string) => ({
    url: () => 'http://127.0.0.1:3001/api/runtime/workspaces/' + id + '/status',
    request: () => ({ method: () => 'GET' }),
    fromServiceWorker: () => false,
    frame: () => page,
    status: () => 200,
    ok: () => true,
    json: () => ({ id, status: 'failed', metadata: { managerWorkspace: { id, status: 'failed', error: 'PRIVATE' } } }),
  });

  try {
    const listeners = page.listeners('response');
    assert.equal(listeners.length, 1);
    await listeners[0](response('ws-private-neighbor'));
    await assert.rejects(readFile(dir + '/failure-1'), { code: 'ENOENT' });
    await listeners[0](response('ws-private-target'));

    const marker = JSON.parse(await readFile(dir + '/failure-1', 'utf8'));
    assert.deepEqual(Object.keys(marker).sort(), ['at', 'tag']);
    assert.equal(marker.tag, opaqueWorkspace(salt, 'ws-private-target'));
  } finally {
    stop();
    delete process.env.VC_FAILURE_DIR;
    delete process.env.VC_FAILURE_SALT;

    for (const key of [...Object.keys(options), 'VC_FAILURE_DIR', 'VC_FAILURE_SALT']) {
      if (previous[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = previous[key];
      }
    }
    await rm(root, { recursive: true, force: true });
  }
});

test('fixed marker path and bounded private file only', async () => {
  const { readMarker, writeMarker, permitsFailureMarker } = await import('./failure-marker.js');
  const { mkdtemp, rm, symlink, writeFile, unlink } = await import('node:fs/promises');

  const root = await mkdtemp('/tmp/marker-'),
    parent = await mkdtemp(root + '/vc-private-'),
    dir = await mkdtemp(parent + '/failure-');

  const tag = 'a'.repeat(64);

  try {
    assert.equal(permitsFailureMarker({ VC_FAILURE_DIAGNOSTIC: '1' }), false);
    await writeMarker(root, dir, 0, 100, tag);
    assert.deepEqual(await readMarker(root, dir, 0), { at: 100, tag });
    await assert.rejects(readMarker(root, dir, -1));
    await assert.rejects(readMarker(parent, dir, 0));
    await symlink(dir + '/failure-0', dir + '/failure-1');
    await assert.rejects(readMarker(root, dir, 1));
    await symlink(dir + '/failure-0', dir + '/failure-2.tmp');
    await assert.rejects(writeMarker(root, dir, 2, 101, tag));
    await unlink(dir + '/failure-1');
    await writeFile(dir + '/failure-1', 'x'.repeat(257), { mode: 0o600 });
    await assert.rejects(readMarker(root, dir, 1));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('collector keeps previous pods scoped to one scenario, including stale or unmatched markers', async () => {
  const { failureCollector } = await import('./failure-collector.js');
  const { writeMarker } = await import('./failure-marker.js');
  const { mkdtemp, readFile, rm } = await import('node:fs/promises');
  const root = await mkdtemp('/tmp/scenario-');
  const parent = await mkdtemp(root + '/vc-private-');
  const dir = await mkdtemp(parent + '/failure-');

  const env = {
    VC_FAILURE_DIAGNOSTIC: '1',
    GITHUB_ACTIONS: 'true',
    RUNNER_ENVIRONMENT: 'github-hosted',
    RUNNER_OS: 'Linux',
    GITHUB_EVENT_NAME: 'schedule',
    GITHUB_REF: 'refs/heads/main',
    GITHUB_WORKFLOW_REF: 'openaxcloud/vibecore/.github/workflows/e2e-runtime.yml@refs/heads/main',
  };

  const preview = pod('ws-private-p', 'private-p', 'False', 'Insufficient memory');
  const terminal = pod('ws-private-t', 'private-t', 'False', 'Insufficient cpu');

  let budgetReads = 0;

  const cpuEnv = { ...env, VC_FAILURE_CPU_BUDGET: '0' };

  const poll = failureCollector(
    cpuEnv,
    root,
    dir,
    ns,
    salt,
    async () => JSON.stringify({ items: [preview, terminal] }),
    root,
    async () => {
      budgetReads++;
      return [
        JSON.stringify({
          items: [{ metadata: { name: ns + '-control-plane' }, status: { allocatable: { cpu: '1' } } }],
        }),
        JSON.stringify({
          items: [
            {
              ...terminal,
              metadata: {
                ...terminal.metadata,
                labels: { 'vibecore.ai/workspace-id': 'ws-private-t', 'vibecore.ai/project-id': 'private-project' },
              },
              status: { phase: 'Pending' },
            },
          ],
        }),
      ];
    },
  );
  const read = async (suffix: string) => {
    const raw = await readFile(root + '/workspace-scheduling-' + suffix + '.json', 'utf8');
    assert.doesNotMatch(raw, /private|ws-|[0-9a-f]{64}|Insufficient/i);

    return JSON.parse(raw);
  };

  const tag = (suffix: string) => opaqueWorkspace(salt, 'ws-private-' + suffix);

  try {
    await writeMarker(root, dir, 0, Date.now(), tag('p'));
    await writeMarker(root, dir, 0, Date.now(), tag('t'), 'terminal', opaqueWorkspace(salt, 'private-project'));

    // Both markers already exist. A disabled collector must perform neither inventory read.
    for (const diagnostic of [undefined, '0']) {
      for (const budget of [undefined, '0', '1']) {
        let reads = 0;

        const disabled = failureCollector(
          { ...env, VC_FAILURE_DIAGNOSTIC: diagnostic, VC_FAILURE_CPU_BUDGET: budget },
          root,
          dir,
          ns,
          salt,
          async () => {
            reads++;
            return '{}';
          },
          root,
          async () => {
            reads++;
            return ['{}', '{}'];
          },
        );
        await disabled();
        assert.equal(reads, 0);
        await assert.rejects(read('terminal-0'), { code: 'ENOENT' });
      }
    }

    for (const budget of [undefined, '0']) {
      let reads = 0;

      const ordinary = failureCollector(
        { ...env, VC_FAILURE_CPU_BUDGET: budget },
        root,
        dir,
        ns,
        salt,
        async () => JSON.stringify({ items: [preview, terminal] }),
        root,
        async () => {
          reads++;
          return ['{}', '{}'];
        },
      );
      await ordinary();
      assert.equal(reads, 0);
      assert.equal('cpuBudget' in (await read('terminal-0')), false);
    }
    await poll();
    assert.deepEqual((await read('0')).categories, ['memory']);
    assert.deepEqual((await read('terminal-0')).categories, ['cpu']);
    assert.equal(budgetReads, 0);
    cpuEnv.VC_FAILURE_CPU_BUDGET = '1';
    await writeMarker(root, dir, 1, Date.now(), tag('t'), 'terminal', opaqueWorkspace(salt, 'private-project'));
    await writeMarker(root, dir, 1, Date.now() - 3000, tag('p'));
    await poll();
    assert.equal(budgetReads, 1);
    assert.deepEqual((await read('terminal-1')).cpuBudget, {
      allocatableMilliCPU: 1000,
      assignedMilliCPU: 0,
      pendingMilliCPU: 250,
    });
    assert.equal((await read('terminal-1')).relation, 'same-pod');
    assert.equal((await read('terminal-1')).priorPodPresent, true);
    assert.equal((await read('1')).scheduling, 'unknown');
    assert.equal((await read('1')).priorPodPresent, null);
    Object.assign(terminal.status, { phase: 'Pending' });
    Object.assign(terminal.metadata, {
      labels: {
        'vibecore.ai/workspace-id': 'ws-private-t',
        'vibecore.ai/project-id': 'private-project',
      },
    });
    for (const [retry, age, project] of [
      [0, 0, 'private-project'],
      [1, 0, 'other'],
      [2, 3000, 'private-project'],
    ] as const) {
      await writeMarker(root, dir, retry, Date.now() - age, tag('t'), 'static-running', opaqueWorkspace(salt, project));
      await poll();
      assert.equal((await read('static-running-' + retry)).pendingSample, retry === 0 ? 'cpu-at-sample' : 'unknown');
    }
    // Reuse one fresh static marker with independent collector instances.
    const diagnosticCases = [
      [terminal, { ...terminal, metadata: { ...terminal.metadata, uid: 'duplicate-private' } }],
      [{ ...terminal, status: { ...terminal.status, phase: 'Running' } }],
      [{ ...terminal, spec: { ...terminal.spec, nodeName: 'private-node' } }],
    ];
    for (const items of diagnosticCases) {
      await writeMarker(root, dir, 0, Date.now(), tag('t'), 'static-running', opaqueWorkspace(salt, 'private-project'));
      const sample = failureCollector(env, root, dir, ns, salt, async () => JSON.stringify({ items }), root);
      await sample();
      assert.deepEqual(await read('static-running-0'), { retry: 0, pendingSample: 'unknown' });
    }
    await writeMarker(root, dir, 2, Date.now(), tag('missing'));
    await poll();
    assert.equal((await read('2')).scheduling, 'unknown');
    assert.equal((await read('2')).priorPodPresent, null);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('single-node CPU budget binds pod UID and both workspace and project, and counts active assigned pods only', async () => {
  const { cpuBudget } = await import('./failure-scheduling.js');
  const name = ns + '-control-plane';
  const nodes = [{ metadata: { name }, status: { allocatable: { cpu: '1.5' } } }];
  const key = 'ws-private-a';
  const base = pod(key, 'uid-private', 'False', 'Insufficient cpu');

  const target = {
    ...base,
    metadata: {
      ...base.metadata,
      labels: { 'vibecore.ai/project-id': 'private-project', 'vibecore.ai/workspace-id': key },
    },
    status: { ...base.status, phase: 'Pending' },
  };
  const assigned = {
    ...base,
    metadata: { ...base.metadata, name: 'private-system', namespace: 'other' },
    spec: {
      ...base.spec,
      nodeName: name,
      initContainers: [{ resources: { requests: { cpu: '400m' } } }],
      overhead: { cpu: '10m' },
    },
    status: { phase: 'Running' },
  };

  const inputs = [assigned, { ...assigned, status: { phase: 'Succeeded' } }, target];

  const calculate = (
    list: typeof nodes,
    items: Parameters<typeof cpuBudget>[1],
    project = 'private-project',
    uid = base.metadata.uid,
  ) => cpuBudget(list, items, ns, salt, opaqueWorkspace(salt, key), opaqueWorkspace(salt, project), uid);
  assert.deepEqual(calculate(nodes, inputs), {
    allocatableMilliCPU: 1500,
    assignedMilliCPU: 410,
    pendingMilliCPU: 250,
  });
  assert.equal(calculate(nodes, inputs, 'foreign-project'), null);
  assert.equal(calculate(nodes, inputs, 'private-project', 'old-uid'), null);
  assert.equal(calculate(nodes, [...inputs, target]), null);
  assert.equal(calculate([...nodes, ...nodes], inputs), null);
  assert.equal(calculate(nodes, [target, { ...assigned, spec: { ...assigned.spec, resources: {} } }]), null);
});
