import { expect, it, vi } from 'vitest';
import { action, loader } from './api.projects.$projectId.ide-panel.$panel';
import { apiRequest } from '~/lib/enterprise-api.server';

vi.mock('~/lib/enterprise-api.server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/lib/enterprise-api.server')>()),
  apiRequest: vi.fn(),
}));

it('reloads the serialized workflow from the in-memory project API after creation', async () => {
  const projectId = 'fixture-workflows';
  const params = { projectId, panel: 'workflows' };
  const project = '/projects/' + projectId;
  const url = 'https://app.test/api' + project + '/ide-panel/workflows';
  const name = 'Fixture inerte';
  const command = '# fixture';
  const body = new FormData();

  body.set('intent', 'create-workflow');
  body.set('name', name);
  body.set('command', command);
  body.set('executionMode', 'sequential');

  // Only the serialized request crosses from action to loader. No backend storage.
  const api = vi.mocked(apiRequest);
  const envPath = project + '/env-vars';

  api.mockResolvedValueOnce({ envVars: [] }).mockResolvedValueOnce({});

  const route = { params, url: new URL(url), pattern: '/api/projects/:projectId/ide-panel/:panel', context: {} };
  const request = new Request(url, { method: 'POST', body });

  expect(await action({ ...route, request })).toMatchObject({ data: { ok: true } });
  expect(api.mock.calls.map(([, path, init]) => [init?.method ?? 'GET', path])).toEqual([
    ['GET', envPath],
    ['PUT', envPath],
  ]);

  const row = JSON.parse(String(api.mock.calls[1][2]?.body)) as { key: string; value: string };

  expect(row.key).toBe('VIBECORE_WORKFLOWS_STATE');

  const state = JSON.parse(row.value) as { workflows: Array<{ id: number; name: string }> };
  const created = state.workflows.filter((workflow) => workflow.name === name);

  expect(created).toHaveLength(1);
  expect(created[0]).toMatchObject({
    id: expect.any(Number),
    projectId,
    executionMode: 'sequential',
    isRunButton: false,
    isSystem: false,
    schedule: { enabled: false, cron: null },
    tasks: [expect.objectContaining({ command, targetWorkflowId: null })],
  });
  expect(state).toMatchObject({ runs: [] });

  api.mockClear();

  const replies = new Map<string, unknown>([
    [project, { project: { id: projectId } }],
    [envPath, { envVars: [row] }],
    [project + '/dashboard', {}],
    [project + '/activity', {}],
    [project + '/packages', { dependencies: [] }],
    [project + '/scheduled-tasks', { tasks: [] }],
  ]);

  api.mockImplementation(async (_, path) => replies.get(path));

  const result = await loader({ ...route, request: new Request(url) });

  expect(api.mock.calls.map(([, path, init]) => [init?.method ?? 'GET', path]).sort()).toEqual(
    [...replies.keys()].map((path) => ['GET', path]).sort(),
  );
  expect(result).toMatchObject({
    data: {
      panel: 'workflows',
      status: 'ok',
      data: { workflowsState: state, scheduledTasks: [], scheduledWorkflowsDue: [] },
    },
  });
});
