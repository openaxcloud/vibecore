import { createHash } from 'node:crypto';
import { expect, test, vi } from 'vitest';
import { registrationLease } from './runtime-lease.js';

const mocks = vi.hoisted(() => ({ exec: vi.fn(), read: vi.fn() }));
vi.mock('node:child_process', () => ({ execFileSync: mocks.exec }));
vi.mock('node:fs', () => ({ readFileSync: mocks.read, writeFileSync: vi.fn(), mkdirSync: vi.fn() }));

test('local scheduled registration only, one owner stop, status and identity checks, no redirects', async () => {
  const ns = 'vc-private-0123456789abcdef';
  const context = 'kind-' + ns;
  const directory = '/synthetic/vc-private-abcdef';
  const kubeconfig = directory + '/kubeconfig';
  const address = 'http://127.0.0.1:3001';
  const id = 'ws-' + createHash('sha256').update('p:u').digest('hex').slice(0, 16);
  const owner = { user: { id: 'u' }, organization: { id: 'o' }, token: 'PRIVATE' };
  const registration = { url: () => address + '/auth/register', status: () => 201 };
  let live = false;
  const fetchMock = vi.fn(async (url: string, opts: RequestInit) => {
    expect(opts.redirect).toBe('error');
    expect(opts.headers).toEqual({ authorization: 'Bearer PRIVATE' });
    if (opts.method === 'POST') {
      expect(url).toBe(address + '/api/runtime/workspaces/' + id + '/stop');
      live = false;
      return new Response(null, { status: 204 });
    }
    expect(url).toBe(address + '/api/runtime/workspaces/' + id + '/status');
    return Response.json({ id, status: 'stopped', runtimeMode: 'remote-kubernetes' });
  });
  vi.stubGlobal('fetch', fetchMock);
  try {
    vi.stubEnv('VC_PRIVATE_SCENARIO_LEASE', '0');
    expect(registrationLease(registration, owner)).toBeUndefined();
    for (const [key, value] of Object.entries({
      GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'schedule', GITHUB_REF: 'refs/heads/main',
      GITHUB_WORKFLOW_REF: 'openaxcloud/vibecore/.github/workflows/e2e-runtime.yml@refs/heads/main',
      RUNNER_ENVIRONMENT: 'github-hosted', RUNNER_OS: 'Linux', RUNNER_TEMP: '/synthetic',
      DOCKER_HOST: 'unix:///var/run/docker.sock', KUBECONFIG: kubeconfig,
      PRIVATE_RUNTIME_RECIPE_ID: ns, RUNTIME_API_E2E_NAMESPACE: ns, RUNTIME_API_E2E_API_URL: address,
      RUNTIME_E2E_BROWSER_PREFLIGHT: '1', RUNTIME_API_E2E_PRIVATE_RECIPE: '1', VC_PRIVATE_SCENARIO_LEASE: '1',
    })) vi.stubEnv(key, value);
    expect(() => registrationLease({ ...registration, url: () => 'https://invalid.test/auth/register' }, owner)).toThrow();
    expect(mocks.exec).not.toHaveBeenCalled();
    mocks.read.mockReturnValue(JSON.stringify({ name: ns, directory, kubeconfig }));
    mocks.exec.mockImplementation((cmd, args) => {
      if (cmd === 'docker' && args[0] === 'inspect') return ns;
      expect(cmd).toBe('kubectl');
      expect(args.slice(0, 2)).toEqual(['--kubeconfig', kubeconfig]);
      if (args[2] === 'config') return JSON.stringify({
        'current-context': context,
        contexts: [{ name: context, context: { cluster: context, user: context } }],
        clusters: [{ name: context, cluster: { server: 'https://127.0.0.1:12345', 'certificate-authority-data': 'OMITTED' } }],
        users: [{ name: context, user: { 'client-certificate-data': 'OMITTED', 'client-key-data': 'OMITTED' } }],
      });
      expect(args.slice(2, 5)).toEqual(['--context', context, 'get']);
      if (args[5] === 'nodes') return JSON.stringify({ items: [{ metadata: { name: ns + '-control-plane' },
        status: { allocatable: { cpu: '2' }, conditions: [{ type: 'Ready', status: 'True' }] } }] });
      expect(args[5]).toBe('pods');
      return JSON.stringify({ items: live ? [{
        metadata: { name: 'workspace-' + id, uid: 'uid', namespace: ns, labels: {
          'app.kubernetes.io/name': 'vibecore-workspace', 'vibecore.ai/org-id': 'o',
          'vibecore.ai/project-id': 'p', 'vibecore.ai/workspace-id': id,
        } },
        spec: { containers: [{ name: 'workspace-agent', image: 'vc-private-agent:' + ns, resources: { requests: { cpu: '375m' } } }] },
        status: { phase: 'Pending' },
      }] : [] });
    });
    const finish = registrationLease(registration, owner);
    live = true;
    expect(fetchMock).not.toHaveBeenCalled();
    await finish!();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(mocks.exec.mock.calls)).not.toContain('PRIVATE');
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});
