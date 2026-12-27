import { afterEach, describe, expect, it, vi } from 'vitest';
// eslint-disable-next-line no-restricted-imports -- NodeNext service test uses its production module.
import type { ApiStore } from '../store.js';
// eslint-disable-next-line no-restricted-imports -- NodeNext service test uses its production module.
import { WorkspaceAdmissionClient, type WorkspaceManagerRequest } from '../workspace-admission.js';

afterEach(() => vi.unstubAllEnvs());

describe('workspace admission client owner fence', () => {
  it('rejects a delayed stop authorized before transfer when the current generation has another owner', async () => {
    vi.stubEnv('WORKSPACE_ADMISSION_V2_QUOTA_ENABLED', 'true');

    const request = vi.fn(async () => ({
      id: 'ws-test',
      orgId: 'target',
      admission: { generation: 'new-generation', state: 'ACTIVE' },
    }));

    const client = new WorkspaceAdmissionClient({} as ApiStore, request as WorkspaceManagerRequest);
    await expect(client.stop('ws-test', 'source')).rejects.toMatchObject({
      code: 'WORKSPACE_PROJECT_MISMATCH',
      statusCode: 409,
    });
    expect(request.mock.calls).toHaveLength(1);
  });

  it('carries the observed generation so a transfer after the read cannot stop its successor', async () => {
    vi.stubEnv('WORKSPACE_ADMISSION_V2_QUOTA_ENABLED', 'true');

    const calls: Array<{ path: string; body?: RequestInit['body'] }> = [];

    const request: WorkspaceManagerRequest = async <T>(path: string, init?: RequestInit) => {
      calls.push({ path, body: init?.body });
      return {
        id: 'ws-test',
        orgId: 'source',
        admission: { generation: 'observed-generation', state: 'RELEASED' },
      } as T;
    };

    const client = new WorkspaceAdmissionClient({} as ApiStore, request);
    await client.stop('ws-test', 'source');
    expect(calls).toEqual([
      { path: '/v2/workspaces/ws-test', body: undefined },
      { path: '/v2/workspaces/ws-test/stop', body: JSON.stringify({ generation: 'observed-generation' }) },
    ]);
  });
});

describe('manager generation receipt for project deletion', () => {
  const generation = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const pin = 'start:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb:' + generation;

  const released = {
    id: 'ws',
    orgId: 'org',
    projectId: 'p',
    status: 'STOPPED',
    admission: { generation, state: 'RELEASED' },
  };

  it.each([
    { ...released, id: 'other' },
    { ...released, orgId: 'other' },
    { ...released, projectId: 'other' },
    { ...released, admission: { generation: 'other', state: 'RELEASED' } },
    { ...released, admission: { generation, state: 'PROVISIONING' } },
    { ...released, status: 'RUNNING' },
  ])('rejects a mismatched or incomplete receipt', async (receipt) => {
    vi.stubEnv('WORKSPACE_ADMISSION_V2_ENABLED', 'true');

    const request = vi.fn().mockResolvedValue(receipt);
    const client = new WorkspaceAdmissionClient({} as ApiStore, request);
    expect(await client.invalidateReservedStarts('ws', 'p', 'org', [pin])).toBe(false);
    expect(request.mock.calls.every(([path, init]) => path === '/v2/workspaces/ws' && !init)).toBe(true);
  });

  it('refuses a release acknowledgement when its final generation has changed', async () => {
    vi.stubEnv('WORKSPACE_ADMISSION_V2_ENABLED', 'true');

    const request = vi
      .fn()
      .mockResolvedValueOnce({ ...released, admission: { generation, state: 'RESERVED' } })
      .mockResolvedValueOnce({ released: true })
      .mockResolvedValueOnce({ ...released, admission: { generation: 'other', state: 'RELEASED' } });
    const client = new WorkspaceAdmissionClient({} as ApiStore, request);
    expect(await client.invalidateReservedStarts('ws', 'p', 'org', [pin])).toBe(false);
    expect(request.mock.calls[1]).toEqual([
      '/v2/workspaces/ws/release',
      {
        method: 'POST',
        body: JSON.stringify({ generation, deadlineMs: 0 }),
      },
    ]);
  });

  it('keeps legacy or mixed pending requests without contacting the manager', async () => {
    vi.stubEnv('WORKSPACE_ADMISSION_V2_ENABLED', 'true');

    const request = vi.fn();
    const client = new WorkspaceAdmissionClient({} as ApiStore, request);
    expect(await client.invalidateReservedStarts('ws', 'p', 'org', [pin, 'start:old'])).toBe(false);
    expect(request).not.toHaveBeenCalled();
  });
});
