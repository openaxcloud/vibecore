/** @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { cleanup, fireEvent, render } from '@testing-library/react';
import React from 'react';
import ts from 'typescript';
import { afterEach, expect, it, vi } from 'vitest';
import { action, loader } from './api.projects.$projectId.ide-panel.$panel';
import { donneesDuFormulaire } from '~/lib/forms/donnees-du-formulaire';

// Render the private component without mounting the rest of the IDE.
function workflowPanel() {
  const source = readFileSync('app/components/chat/BaseChat.tsx', 'utf8');
  const ast = ts.createSourceFile('BaseChat.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

  const panel = ast.statements.find(
    (node) => ts.isFunctionDeclaration(node) && node.name?.text === 'ProjectWorkflowsPanel',
  )!;

  const { outputText } = ts.transpileModule(panel.getText(ast), {
    compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022 },
  });
  const scope = {
    React,
    useState: React.useState,
    useTranslation: () => ({ t: (key: string) => key }),
    resolvedBaseChatLanguage: () => 'en',
    PanelButton: 'button',
    PanelInput: 'input',
    ConfirmSubmitForm: ({ children }: React.PropsWithChildren) => <form>{children}</form>,
    PanelEmptyState: () => null,
    PhraseAvecCode: () => null,
  };

  return new Function(...Object.keys(scope), outputText + '\nreturn ProjectWorkflowsPanel;')(...Object.values(scope));
}

const Panel = workflowPanel();
const origin = 'https://fixture.invalid';
const params = { projectId: 'fixture', panel: 'workflows' };
const key = 'VIBECORE_WORKFLOWS_STATE';

const tasks = ['A', 'B', 'C'].map((command, orderIndex) => ({
  id: orderIndex + 1,
  command,
  orderIndex,
  taskType: 'shell',
  targetWorkflowId: null,
}));

function fixture(refuse = false) {
  let stored = JSON.stringify({ workflows: [{ id: 7, name: 'Fixture', enabled: false, tasks }], runs: [] });

  const writes: string[] = [];
  const unexpected: string[] = [];
  vi.stubEnv('SAAS_API_URL', origin);
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, { ...init, signal: undefined });
    const path = request.url.slice((origin + '/projects/fixture').length);

    if (request.url.startsWith(origin + '/projects/fixture')) {
      if (request.method === 'GET' && path === '/env-vars') {
        return Response.json({ envVars: [{ key, value: stored }] });
      }

      if (request.method === 'GET' && ['', '/dashboard', '/packages', '/activity', '/scheduled-tasks'].includes(path)) {
        return Response.json({ project: { id: 'fixture' } });
      }

      if (request.method === 'PUT' && path === '/env-vars') {
        const body = await request.json();
        expect(body.key).toBe(key);
        writes.push(body.value);

        if (refuse) {
          return Response.json({ error: 'fixture' }, { status: 503 });
        }

        stored = body.value;

        return Response.json({});
      }
    }

    unexpected.push(request.method + ' ' + request.url);
    throw new Error('Unexpected fixture request');
  });

  return { stored: () => stored, writes, unexpected };
}

function args(fields?: Record<string, string>) {
  return {
    params,
    context: {},
    request: new Request(origin + '/api/projects/fixture/ide-panel/workflows', {
      method: fields ? 'POST' : 'GET',
      headers: { cookie: 'vc_session=fixture', 'content-type': 'application/x-www-form-urlencoded' },
      body: fields ? new URLSearchParams(fields).toString() : undefined,
    }),
  };
}

async function read() {
  const result = (await loader(args())) as {
    data: { data: { workflowsState: { workflows: { tasks: typeof tasks }[] } } };
  };
  return result.data.data;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it.each([false, true])('drops C on A and reopens from storage (refuse=%s)', async (refuse) => {
  const store = fixture(refuse);
  const before = store.stored();

  const submit = vi.fn((event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    return Object.fromEntries(donneesDuFormulaire(event)) as Record<string, string>;
  });
  const mount = async () => {
    const view = render(<Panel data={await read()} busy={false} onSubmit={submit} />);
    fireEvent.click(view.getByText('Fixture'));

    return view;
  };

  const view = await mount();
  const dataTransfer = new Map<string, string>();

  const drag = {
    dataTransfer: { setData: dataTransfer.set.bind(dataTransfer), getData: dataTransfer.get.bind(dataTransfer) },
  };
  fireEvent.dragStart(view.getByTestId('workflow-task-3').querySelector('[draggable]')!, drag);
  fireEvent.dragOver(view.getByTestId('workflow-task-1'), drag);
  fireEvent.drop(view.getByTestId('workflow-task-1'), drag);
  expect(submit).toHaveBeenCalledTimes(1);

  const fields = submit.mock.results[0].value;
  expect(fields).toEqual({ intent: 'reorder-task', workflowId: '7', taskId: '3', toIndex: '0' });

  const result = await action(args(fields)).catch((error: unknown) => error);
  view.unmount();
  expect(store.writes).toHaveLength(1);

  if (refuse) {
    expect(result).toMatchObject({ init: { status: 503 }, data: { error: expect.any(String) } });
    expect(store.stored()).toBe(before);
  } else {
    expect(result).toMatchObject({ data: { ok: true } });
  }

  const reordered = [tasks[2], tasks[0], tasks[1]].map((task, orderIndex) => ({ ...task, orderIndex }));
  expect.soft(JSON.parse(store.writes[0]).workflows[0].tasks).toEqual(reordered);

  const expected = refuse ? tasks : reordered;
  expect.soft(JSON.parse(store.stored()).workflows[0].tasks).toEqual(expected);

  const reader = await mount();
  expect(reader.getAllByTestId(/^workflow-task-\d+$/).map((row) => row.dataset.testid)).toEqual(
    expected.map((task) => 'workflow-task-' + task.id),
  );
  expect(store.unexpected).toEqual([]);
});

it.each(['up', 'down'])('persists move-task %s', async (direction) => {
  const store = fixture();
  expect(await action(args({ intent: 'move-task', workflowId: '7', taskId: '2', direction }))).toMatchObject({
    data: { ok: true },
  });

  const expected = direction === 'up' ? [2, 1, 3] : [1, 3, 2];
  expect((await read()).workflowsState.workflows[0].tasks.map((task) => [task.id, task.orderIndex])).toEqual(
    expected.map((id, index) => [id, index]),
  );
  expect(store.unexpected).toEqual([]);
});
