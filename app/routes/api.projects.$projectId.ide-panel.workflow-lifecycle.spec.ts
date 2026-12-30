import { afterEach, describe, expect, it, vi } from 'vitest';
import { toResponse } from '~/lib/test/rr7-data';

const apiRequest = vi.fn();
vi.mock('~/lib/enterprise-api.server', async () => ({
  ...(await vi.importActual<typeof import('~/lib/enterprise-api.server')>('~/lib/enterprise-api.server')),
  apiRequest: (...args: unknown[]) => apiRequest(...args),
}));
afterEach(() => apiRequest.mockReset());

const key = 'VIBECORE_WORKFLOWS_STATE';
const value = JSON.stringify({ workflows: [{ id: 12 }, { id: 34 }] });

async function submit(intent: string, workflowId: number, initial = false) {
  const { action } = await import('./api.projects.$projectId.ide-panel.$panel');
  apiRequest.mockResolvedValueOnce({
    envVars: initial
      ? []
      : [
          { key, scope: 'preview', value: JSON.stringify({ workflows: [{ id: 56 }] }) },
          { key, scope: 'production', value },
        ],
  });

  if (intent === 'set-schedule') {
    apiRequest.mockResolvedValueOnce({ tasks: [] });
  }

  return toResponse(
    await action({
      request: new Request('https://app.test/api/projects/fixture/ide-panel/workflows?lang=en', {
        method: 'POST',
        body: new URLSearchParams({
          intent,
          workflowId: String(workflowId),
          cron: '0 10 * * *',
          scheduleEnabled: 'true',
        }),
      }),
      params: { projectId: 'fixture', panel: 'workflows' },
    } as any),
  );
}

describe('workflow panel persistence', () => {
  it('guards removal with the exact production state the panel edited', async () => {
    expect((await submit('delete-workflow', 12)).status).toBe(200);

    const [, path, options] = apiRequest.mock.calls[1];
    expect(path).toBe('/projects/fixture/env-vars');
    expect(options.method).toBe('PUT');

    const body = JSON.parse(options.body);
    expect(body).toMatchObject({ key, expectedValue: value });
    expect(JSON.parse(body.value).workflows).toEqual([expect.objectContaining({ id: 34 })]);
  });
  it.each([true, false])('guards scheduling with the persisted workflow version (initial %s)', async (initial) => {
    const id = initial ? 1001 : 12;
    expect((await submit('set-schedule', id, initial)).status).toBe(200);

    const expected = initial ? JSON.parse(apiRequest.mock.calls[2][2].body).value : value;

    if (initial) {
      expect(JSON.parse(apiRequest.mock.calls[2][2].body)).toMatchObject({ key, expectedValue: null });
    }

    const [, path, options] = apiRequest.mock.calls[initial ? 3 : 2];
    expect(path).toBe('/projects/fixture/scheduled-tasks');
    expect(JSON.parse(options.body)).toMatchObject({ workflowId: id, expectedWorkflowState: expected });
    expect(JSON.parse(apiRequest.mock.calls.at(-1)![2].body)).toMatchObject({ key, expectedValue: expected });
  });
  it.each(['delete-workflow', 'set-schedule'])('rejects %s for a preview-only ID before writing', async (intent) => {
    expect((await submit(intent, 56)).status).toBe(404);
    expect(apiRequest).toHaveBeenCalledTimes(1);
  });
});
