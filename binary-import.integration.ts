import { resolveObjectURL } from 'node:buffer';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { downloadFile } from './app/components/workbench/file-tree-download';
import { FilesStore } from './app/lib/stores/files';
import type { WorkspaceK8sClient } from './packages/k8s-client/src/index';
import { RemoteKubernetesRuntimeAdapter } from './packages/runtime-remote/src/index';

import { buildApiApp } from './services/api/src/app.js';
import { LocalProjectStorage } from './services/api/src/project-storage.js';
import { TestApiStore } from './services/api/src/tests/test-api-store.js';
import { buildWorkspaceAgentApp } from './services/workspace-agent/src/app.js';
import { buildWorkspaceManagerApp } from './services/workspace-manager/src/app.js';
import { JsonWorkspaceStore, WorkspaceManager } from './services/workspace-manager/src/manager.js';

/*
 * Three real HTTP servers: API, manager token issuer and workspace agent. The
 * archive/API tree and the agent tree are separate disposable disk directories.
 * API auth/metadata use TestApiStore; manager metadata use JsonWorkspaceStore.
 * No Kubernetes/PG/PVC recovery is claimed. Every K8s or event call throws; no
 * fake successful read or file-write response can satisfy these assertions.
 */
describe('Remote binary import', () => {
  const projectStorage = new LocalProjectStorage();
  const tokenSecret = 'binary-import-local-test-only';

  let root: string;
  let store: TestApiStore;
  let storageRoot: string;
  let agentRoot: string;
  let projectId: string;
  let workspaceId: string;
  let baseUrl: string;
  let app: Awaited<ReturnType<typeof buildApiApp>>;
  let agent: ReturnType<typeof buildWorkspaceAgentApp>;
  let managerApp: ReturnType<typeof buildWorkspaceManagerApp>;
  let forbiddenCalls = 0;

  const forbidInfrastructureCall = (): never => {
    forbiddenCalls += 1;
    throw new Error('This disk/HTTP test must not perform infrastructure or event operations');
  };
  const k8s: WorkspaceK8sClient = {
    apply: forbidInfrastructureCall,
    delete: forbidInfrastructureCall,
    get: forbidInfrastructureCall,
    getPod: forbidInfrastructureCall,
    streamPodLogs: forbidInfrastructureCall,
    scale: forbidInfrastructureCall,
    annotate: forbidInfrastructureCall,
    listByLabel: forbidInfrastructureCall,
  };
  beforeEach(async () => {
    store = new TestApiStore();
    forbiddenCalls = 0;
    root = await mkdtemp(join(tmpdir(), 'vibecore-snapshot-agent-encoding-'));
    storageRoot = join(root, 'api-storage');
    agentRoot = join(root, 'agent-workspace');
    await mkdir(agentRoot);
    vi.stubEnv('PROJECT_STORAGE_DIR', storageRoot);
    vi.stubEnv('WORKSPACE_MANAGER_SHARED_SECRET', 'snapshot-manager-local-fixture');
    vi.stubEnv('SANDBOX_RUNTIME', 'gvisor-pod');
    vi.stubEnv('DB_ROLLBACK_ENABLED', 'false');
    vi.stubEnv('WORKSPACE_ADMISSION_V2_QUOTA_ENABLED', 'false');
    vi.stubEnv('WORKSPACE_ADMISSION_V2_ENABLED', 'false');

    const owner = await store.createUser({
      email: 'binary-import@example.test',
      name: 'Binary import fixture',
      passwordHash: 'unused',
    });
    const organization = await store.createOrganization({
      name: 'Binary import fixture',
      slug: 'binary-import-fixture',
      ownerUserId: owner.id,
    });
    await store.createSession({
      userId: owner.id,
      token: 'binary-import-session-fixture',
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    await store.upsertSubscription({ organizationId: organization.id, planKey: 'team', status: 'ACTIVE' });
    projectId = (await store.createProject({ organizationId: organization.id, name: 'Project', slug: 'project' })).id;

    workspaceId = (await store.createWorkspace({ projectId, name: 'Workspace', runtimeMode: 'remote-kubernetes' })).id;

    const managerStore = new JsonWorkspaceStore(join(root, 'manager', 'workspaces.json'));
    await managerStore.create({
      id: workspaceId,
      orgId: organization.id,
      projectId,
      plan: 'team',
      status: 'RUNNING',
      pvcName: 'fixture-only-no-pvc',
      podName: 'fixture-only-no-pod',
      serviceName: 'fixture-only-no-service',
      agentTokenSecretName: 'fixture-only-no-k8s-secret',
    });
    managerApp = buildWorkspaceManagerApp(
      new WorkspaceManager(managerStore, k8s, { publish: forbidInfrastructureCall }, tokenSecret),
    );
    vi.stubEnv('WORKSPACE_MANAGER_URL', await managerApp.listen({ host: '127.0.0.1', port: 0 }));

    agent = buildWorkspaceAgentApp({ workspaceId, workspaceRoot: agentRoot, tokenSecret });
    vi.stubEnv('WORKSPACE_AGENT_URL_TEMPLATE', await agent.listen({ host: '127.0.0.1', port: 0 }));
    app = await buildApiApp({ store, projectStorage });
    baseUrl = await app.listen({ host: '127.0.0.1', port: 0 });
  });

  afterEach(async () => {
    await app?.close();
    await agent?.close();
    await managerApp?.close();
    await rm(root, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  it('preserves imported bytes through disk and Blob', async () => {
    await store.upsertProjectIdeState({ projectId, state: { files: { entries: [] } } });

    const remote = new RemoteKubernetesRuntimeAdapter({
      workspaceId,
      baseUrl: baseUrl + '/api/runtime',
      authToken: 'binary-import-session-fixture',
    });

    const files = new FilesStore(remote);
    const link = { href: '', click: vi.fn(), remove: vi.fn() };
    vi.stubGlobal('document', { createElement: () => link, body: { appendChild: vi.fn() } });

    try {
      for (const [name, payload] of Object.entries({
        'été.txt': [239, 187, 191, 65],
        'nul.txt': [65, 0, 66],
        'invalid.bin': [255, 195, 40],
        'empty.bin': [],
      })) {
        const bytes = new Uint8Array(payload);
        const path = '/home/project/' + name;
        expect(await files.createFile(path, bytes)).toBe(true);
        expect(await readFile(join(agentRoot, name))).toEqual(Buffer.from(bytes));

        const result = await remote.readFile(name, { encoding: 'base64' });

        if (process.env.BINARY_LEGACY === '1' && name === 'été.txt') {
          expect(result.encoding).toBe('utf8');
          expect(() => downloadFile(name, result)).toThrow(TypeError);
          expect(link.href).toBe('');
          continue;
        }

        if (process.env.BINARY_LEGACY === '1' && result.encoding !== 'base64') {
          expect(() => downloadFile(name, result)).toThrow(TypeError);
          continue;
        }

        downloadFile(name, result);

        const blob = resolveObjectURL(link.href)!;
        expect(new Uint8Array(await blob.arrayBuffer())).toEqual(bytes);
        URL.revokeObjectURL(link.href);
        console.log(name, 'disk and Blob match', payload);
      }

      const endpoint = `${baseUrl}/api/runtime/workspaces/${workspaceId}/files`;
      const deniedRead = await fetch(`${endpoint}/read?path=nul.txt&encoding=base64`);
      expect(deniedRead.status).toBe(401);

      const deniedCreate = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ path: 'denied.bin', content: 'QQ==', encoding: 'base64' }),
      });
      expect(deniedCreate.status).toBe(401);
      await expect(readFile(join(agentRoot, 'denied.bin'))).rejects.toMatchObject({ code: 'ENOENT' });

      await writeFile(join(agentRoot, 'existing.bin'), 'original');
      await expect(files.createFile('/home/project/existing.bin', new Uint8Array([42]))).rejects.toMatchObject({
        status: 409,
      });
      expect(await readFile(join(agentRoot, 'existing.bin'), 'utf8')).toBe('original');
      expect(forbiddenCalls).toBe(0);
    } finally {
      files.dispose();
      vi.unstubAllGlobals();
    }
  });
});
