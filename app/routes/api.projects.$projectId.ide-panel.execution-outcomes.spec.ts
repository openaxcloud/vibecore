import { beforeEach, describe, expect, it, vi } from 'vitest';
import { toResponse } from '~/lib/test/rr7-data';

const apiRequest = vi.fn();
vi.mock('~/lib/enterprise-api.server', async () => ({
  ...(await vi.importActual<typeof import('~/lib/enterprise-api.server')>('~/lib/enterprise-api.server')),
  apiRequest: (...args: unknown[]) => apiRequest(...args),
}));

// Contract tests with a controlled upstream. No shell command is executed here.
const workflow = {
  id: 42,
  name: 'Fixture',
  enabled: true,
  executionMode: 'sequential',
  tasks: [{ id: 1, orderIndex: 0, taskType: 'shell', command: 'fixture-only' }],
};

let stored: Record<string, any>;
let result: { exitCode?: number; output: string } | Error;
let commandIndex: number;
let failureIndex: number;
beforeEach(() => {
  apiRequest.mockReset();
  commandIndex = 0;
  failureIndex = 0;
  result = { exitCode: 0, output: '{"auditReportVersion":2,"vulnerabilities":{}}' };
  stored = {
    VIBECORE_WORKFLOWS_STATE: { workflows: [workflow], runs: [] },
    VIBECORE_SECURITY_STATE: {
      settings: {},
      scans: [],
      vulnerabilities: [{ id: 'existing', title: 'Existing finding', severity: 'high' }],
    },
  };
  apiRequest.mockImplementation(async (_request, path, options) => {
    if (path.endsWith('/dashboard')) {
      return { workspace: { id: 'fixture-workspace' } };
    }

    if (path.endsWith('/env-vars')) {
      if (options?.method === 'PUT') {
        const body = JSON.parse(options.body);
        stored[body.key] = JSON.parse(body.value);

        return {};
      }

      return { envVars: Object.entries(stored).map(([key, value]) => ({ key, value: JSON.stringify(value) })) };
    }

    if (path.endsWith('/packages')) {
      return { packageManager: 'npm', workspace: { id: 'fixture-workspace' } };
    }

    if (path.endsWith('/commands') || path.endsWith('/packages/install')) {
      const index = commandIndex++;

      if (failureIndex >= 0 && index !== failureIndex) {
        return {
          exitCode: 0,
          output:
            JSON.parse(options.body).args?.[1] === 'npm audit --json'
              ? '{"auditReportVersion":2,"vulnerabilities":{}}'
              : '\n__VIBECORE_GREP_SCAN_V1__:{"complete":true}\n',
        };
      }

      if (result instanceof Error) {
        throw result;
      }

      return result;
    }

    throw new Error(`Unexpected fixture endpoint: ${path}`);
  });
});

async function execute(panel: string, overrides: Record<string, string> = {}) {
  const { action } = await import('./api.projects.$projectId.ide-panel.$panel');

  const response = toResponse(
    await action({
      request: new Request(`http://local.test/api/projects/fixture/ide-panel/${panel}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          intent:
            panel === 'terminal'
              ? 'run-script'
              : panel === 'workflows'
                ? 'run-workflow'
                : panel === 'packages'
                  ? 'install-all'
                  : 'scan',
          script: 'fixture-only',
          workflowId: '42',
          ...overrides,
        }),
      }),
      params: { projectId: 'fixture', panel },
    } as any),
  );

  return { status: response.status, body: await response.json() };
}

for (const panel of ['terminal', 'workflows', 'security']) {
  describe(`${panel} execution response`, () => {
    it('returns the successful persisted execution', async () => {
      const { status, body } = await execute(panel);
      expect(status).toBe(200);
      expect(body.ok).toBe(true);
      expect((body.run ?? body.scan).status).toBe(panel === 'security' ? 'completed' : 'succeeded');
    });

    for (const failure of ['exit', 'timeout', 'missing-exit'] as const) {
      it(`does not report success after ${failure}`, async () => {
        result =
          failure === 'exit'
            ? { exitCode: 7, output: 'fixture execution error' }
            : failure === 'missing-exit'
              ? { output: '{"auditReportVersion":2,"vulnerabilities":{}}' }
              : new Error('fixture upstream timeout');

        const { status, body } = await execute(panel);

        const record =
          panel === 'terminal'
            ? stored.VIBECORE_TERMINAL_STATE.scriptRuns[0]
            : panel === 'workflows'
              ? stored.VIBECORE_WORKFLOWS_STATE.runs[0]
              : stored.VIBECORE_SECURITY_STATE.scans[0];
        expect(record.status).toBe(panel === 'terminal' && failure !== 'exit' ? 'unconfirmed' : 'failed');
        expect(body.ok).toBe(false);
        expect(status).toBe(422);
        expect((body.run ?? body.scan).id).toBe(record.id);

        if (panel === 'terminal') {
          expect(record.output).toBeTruthy();
        }

        if (panel === 'workflows') {
          expect(record.logs.some((entry: any) => entry.level === 'error')).toBe(true);
        }
      });
    }
  });
}

for (const index of [1, 2]) {
  it(`marks the scan failed when enabled subscan ${index} fails and preserves previous findings`, async () => {
    failureIndex = index;
    result = { exitCode: 7, output: 'fixture subscan error' };

    const { status, body } = await execute('security');
    expect(body.ok).toBe(false);
    expect(status).toBe(422);
    expect(stored.VIBECORE_SECURITY_STATE.scans[0].status).toBe('failed');
    expect(stored.VIBECORE_SECURITY_STATE.vulnerabilities.some((item: any) => item.id === 'existing')).toBe(true);
  });
}

it('accepts npm findings exit 1 only with a valid audit report', async () => {
  result = {
    exitCode: 1,
    output: JSON.stringify({ auditReportVersion: 2, vulnerabilities: { example: { severity: 'high', via: [] } } }),
  };

  const { status, body } = await execute('security');
  expect(status).toBe(200);
  expect(body.ok).toBe(true);
  expect(stored.VIBECORE_SECURITY_STATE.vulnerabilities.some((item: any) => item.id === 'npm:example')).toBe(true);
  expect(stored.VIBECORE_SECURITY_STATE.vulnerabilities.some((item: any) => item.id === 'existing')).toBe(true);
});

for (const output of ['{}', '', 'registry unavailable', '{"error":{"code":"ENOAUDIT"}}']) {
  it(`rejects an unusable npm audit report: ${output}`, async () => {
    result = { exitCode: 0, output };

    const { status } = await execute('security');
    expect(status).toBe(422);
    expect(stored.VIBECORE_SECURITY_STATE.vulnerabilities.some((item: any) => item.id === 'existing')).toBe(true);
  });
}

it('does not claim package install success without its exit status', async () => {
  result = { output: 'fixture incomplete response' };
  await expect(execute('packages')).rejects.toMatchObject({
    init: { status: 422 },
    data: { code: 'PACKAGE_RUN_OUTCOME_UNKNOWN', run: { status: 'failed', exitCode: -1 } },
  });
  expect(stored.VIBECORE_PACKAGES_STATE.runs[0].status).toBe('failed');
  expect(stored.VIBECORE_PACKAGES_STATE.runs[0].exitCode).toBe(-1);
  expect(commandIndex).toBe(1);
});

it('keeps a confirmed nonzero package exit distinct from an unknown outcome', async () => {
  result = { exitCode: 7, output: 'fixture confirmed failure' };
  await expect(execute('packages')).rejects.toMatchObject({
    init: { status: 422 },
    data: { code: 'PACKAGE_RUN_FAILED', run: { status: 'failed', exitCode: 7 } },
  });
  expect(stored.VIBECORE_PACKAGES_STATE.runs[0].exitCode).toBe(7);
  expect(commandIndex).toBe(1);
});

it('rejects a scan with no enabled scanner without deleting prior findings', async () => {
  stored.VIBECORE_SECURITY_STATE.settings = { scannerProfile: 'sca', dependencyAuditEnabled: false };

  const { status, body } = await execute('security');
  expect(status).toBe(422);
  expect(body.ok).toBe(false);
  expect(commandIndex).toBe(0);
  expect(stored.VIBECORE_SECURITY_STATE.vulnerabilities[0].id).toBe('existing');
});

it('rejects a package response explicitly marked unsuccessful even with exit zero', async () => {
  result = { exitCode: 0, output: 'fixture unsuccessful', success: false } as typeof result;
  await expect(execute('packages')).rejects.toMatchObject({ init: { status: 422 } });
  expect(stored.VIBECORE_PACKAGES_STATE.runs[0].status).toBe('failed');
});

for (const panel of ['terminal', 'workflows', 'security', 'packages']) {
  it(`rejects null exit status for ${panel}`, async () => {
    result = { exitCode: null, output: '{"auditReportVersion":2,"vulnerabilities":{}}' } as unknown as typeof result;

    if (panel === 'packages') {
      await expect(execute(panel)).rejects.toMatchObject({ init: { status: 422 } });
    } else {
      expect((await execute(panel)).status).toBe(422);
    }
  });
}

describe('workflow schedule lookup', () => {
  it.each(['', '0 12 * * *'])('preserves the schedule when its lookup fails (cron %j)', async (cron) => {
    const { action } = await import('./api.projects.$projectId.ide-panel.$panel');
    const previous = apiRequest.getMockImplementation()!;

    apiRequest.mockImplementation(async (request, path, options) => {
      if (path.endsWith('/scheduled-tasks') && !options?.method) {
        throw new Response(null, { status: 503 });
      }

      return previous(request, path, options);
    });

    const args = {
      request: new Request('http://local.test/api/projects/fixture/ide-panel/workflows', {
        method: 'POST',
        body: new URLSearchParams({
          intent: 'set-schedule',
          workflowId: '42',

          scheduleEnabled: String(Boolean(cron)),
          cron,
        }),
      }),
      params: { projectId: 'fixture', panel: 'workflows' },
    };

    const outcome = await action(args as Parameters<typeof action>[0]).catch((error: unknown) => error);

    expect(toResponse(outcome)).toMatchObject({ status: 503 });
    expect(apiRequest.mock.calls.filter(([, , options]) => options?.method && options.method !== 'GET')).toEqual([]);
  });
});

it('records a lost terminal or SSH acknowledgement without inventing an exit code', async () => {
  stored.VIBECORE_TERMINAL_STATE = {
    sshConnections: [
      { id: 'test', name: 'Fixture', host: 'fixture.invalid', username: 'fixture', status: 'connected' },
    ],
    scriptRuns: [],
  };
  result = new Error('synthetic response lost after handoff');
  failureIndex = -1;

  for (const intent of ['run-script', 'connect-ssh', 'git-ssh']) {
    const response = await execute('terminal', { intent, connectionId: 'test', repoUrl: 'ssh://fixture.invalid/repo' });
    expect(response.body).toMatchObject({
      ok: false,
      code: 'PANEL_EXECUTION_UNCONFIRMED',
      run: { status: 'unconfirmed', exitCode: null },
    });
  }
  expect(commandIndex).toBe(3);
  expect(stored.VIBECORE_TERMINAL_STATE.sshConnections[0].status).toBe('unconfirmed');
  result = { exitCode: 0, output: 'confirmed' };
  failureIndex = commandIndex;
  expect((await execute('terminal')).body.ok).toBe(true);
  expect(commandIndex).toBe(4);
});

it('refuses an empty script before handoff', async () => {
  await expect(execute('terminal', { script: ' ' })).rejects.toMatchObject({ data: { code: 'SCRIPT_REQUIRED' } });
  expect(commandIndex).toBe(0);
});

it.each([{}, { pulled: false, branch: 'main' }, { pulled: true, branch: 'other' }, new Error('lost acknowledgement')])(
  'stops sync when the pull receipt is missing or inconsistent',
  async (receipt) => {
    const calls: string[] = [];
    apiRequest.mockImplementation(async (_request, path) => {
      if (path === '/projects/fixture') {
        return { project: { gitRepositoryUrl: 'https://fixture.invalid/repo' } };
      }

      calls.push(path);

      if (receipt instanceof Error) {
        throw receipt;
      }

      return receipt;
    });
    await expect(execute('git', { intent: 'sync' })).rejects.toMatchObject({
      data: { code: expect.stringMatching(/^GIT_OPERATION_/) },
    });
    expect(calls).toEqual(['/projects/fixture/git/pull']);
  },
);

it('preserves the distinction between a legacy signal sentinel and an explicit exit 1', async () => {
  result = { exitCode: 1, exitCodeConfirmed: false, output: '' } as typeof result;
  expect((await execute('terminal')).body.run).toMatchObject({ status: 'unconfirmed', exitCode: null });
  failureIndex = commandIndex;
  result = { exitCode: 1, output: 'confirmed exit' };
  expect((await execute('terminal')).body.run).toMatchObject({ status: 'failed', exitCode: 1 });
});

it('continues sync once after a matching positive pull receipt', async () => {
  const calls: string[] = [];
  apiRequest.mockImplementation(async (_request, path) => {
    if (path === '/projects/fixture') {
      return { project: { gitRepositoryUrl: 'https://fixture.invalid/repo' } };
    }

    calls.push(path);

    return path.endsWith('/pull') ? { pulled: true, branch: 'main' } : { pushed: true, branch: 'main' };
  });
  expect((await execute('git', { intent: 'sync' })).body.ok).toBe(true);
  expect(calls).toEqual(['/projects/fixture/git/pull', '/projects/fixture/git/push']);
});

it('performs one captive SSH pull and no push after its acknowledgement is lost', async () => {
  const calls: string[] = [];
  apiRequest.mockImplementation(async (_request, path, init) => {
    if (path === '/projects/fixture') {
      return { project: { sourceType: 'github' } };
    }

    if (path.endsWith('/workspaces')) {
      return { workspaces: [{ id: 'w', gitRepositoryUrl: 'ssh://fixture.invalid/repo' }] };
    }

    if (path.endsWith('/env-vars')) {
      return {
        envVars: [
          {
            key: 'VIBECORE_TERMINAL_STATE',
            value: JSON.stringify({ sshConnections: [{ id: 'fixture', host: 'fixture.invalid' }] }),
          },
        ],
      };
    }

    if (path.endsWith('/commands')) {
      calls.push(JSON.parse(init.body).args[1]);
      throw new Error('synthetic lost receipt');
    }

    throw new Error('unexpected fixture call');
  });
  await expect(execute('git', { intent: 'sync', workspaceId: 'w' })).rejects.toMatchObject({
    data: { code: 'GIT_OPERATION_UNCONFIRMED' },
  });
  expect(calls).toHaveLength(1);
  expect(calls[0]).toContain('git merge --ff-only FETCH_HEAD');
  expect(calls[0]).not.toContain('git push ');
});

it.each([
  ['push', 'GIT_PUSH_NON_FAST_FORWARD', 'GIT_PUSH_NON_FAST_FORWARD'],
  ['push', 'ANOTHER_CONFLICT', 'PANEL_REQUEST_FAILED'],
  ['pull', 'GIT_PUSH_NON_FAST_FORWARD', 'PANEL_REQUEST_FAILED'],
])('limits push recovery to a matching 409 for %s with %s', async (intent, code, expected) => {
  const calls: string[] = [];
  apiRequest.mockImplementation(async (_request, path) => {
    if (path === '/projects/fixture') {
      return { project: { gitRepositoryUrl: 'https://fixture.invalid/repo' } };
    }

    calls.push(path);
    throw Response.json({ error: 'fixture-only-provider-detail', code }, { status: 409 });
  });

  const response = execute('git', { intent });
  await expect(response).rejects.toMatchObject({ data: { code: expected }, init: { status: 409 } });
  await expect(response).rejects.not.toMatchObject({ data: { error: 'fixture-only-provider-detail' } });
  expect(calls).toEqual(['/projects/fixture/git/' + intent]);
});

it.each(['pull', 'sync'])('refuses private %s before any workspace command or Git mutation', async (intent) => {
  const calls: string[] = [];
  apiRequest.mockImplementation(async (_request, path) => {
    calls.push(path);

    if (path === '/projects/fixture') {
      return { project: { sourceType: 'github-private', gitRepositoryUrl: 'https://fixture.invalid/repo' } };
    }

    throw new Error('unexpected fixture operation');
  });
  await expect(execute('git', { intent, workspaceId: 'w' })).rejects.toMatchObject({
    data: { code: 'PRIVATE_GIT_PULL_UNAVAILABLE' },
    init: { status: 409 },
  });
  expect(calls).toEqual(['/projects/fixture']);
});
