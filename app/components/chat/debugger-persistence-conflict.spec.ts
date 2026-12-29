import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';

import { panelActionFailureMessage } from '~/lib/panel-action-failure';

// Real submit callback, controlled transport/state; not a browser recipe.
const source = readFileSync(new URL('./BaseChat.tsx', import.meta.url), 'utf8');
const tree = ts.createSourceFile('BaseChat.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

const panel = tree.statements.find(
  (node): node is ts.FunctionDeclaration =>
    ts.isFunctionDeclaration(node) && node.name?.text === 'ProjectIdeApiServicePanel',
)!;
const submit = panel.body!.statements.find(
  (node): node is ts.FunctionDeclaration => ts.isFunctionDeclaration(node) && node.name?.text === 'submit',
)!;

function harness(panelName: string, session?: object, intent = 'stop-session') {
  const setError = vi.fn();
  const reset = vi.fn();

  const loadPanel = vi.fn(async () => {
    setError(undefined);
  });
  const bindings = {
    projectId: 'synthetic-project',
    panel: panelName,
    FormData,
    donneesDuFormulaire: () => {
      const data = new FormData();
      data.set('intent', intent);

      return data;
    },
    fetchPanel: vi.fn().mockResolvedValue(
      Response.json(
        {
          ok: false,
          code: 'DEBUG_STATE_CONFLICT',
          error: 'Confirmed process status; persistence conflicted',
          ...(session ? { session } : {}),
        },
        { status: 409 },
      ),
    ),
    setBusy: vi.fn(),
    setError,
    setActionNotice: vi.fn(),
    loadPanel,
    t: (key: string) => key,
    panelActionFailureMessage,
    window: { dispatchEvent: vi.fn() },
    CustomEvent: class {
      constructor(
        public type: string,
        public options: unknown,
      ) {}
    },
    console: { warn: vi.fn(), error: vi.fn() },
    shouldResetIdePanelFormAfterSubmit: () => true,
    formatProjectPanelActionNotice: () => 'success',
  };
  const compiled = ts.transpileModule(`return (${submit.getText(tree)});`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;

  const run = new Function(...Object.keys(bindings), compiled)(...Object.values(bindings));

  return { ...bindings, reset, run: () => run({ currentTarget: { reset }, preventDefault: vi.fn() }) };
}

describe('Debugger confirmed process with persistence conflict', () => {
  it('reloads authoritative state and keeps the failure notice without resetting the form', async () => {
    const h = harness('debugger', { id: 'synthetic-session', status: 'stopped', persistencePending: true });
    await h.run();
    expect(h.loadPanel).toHaveBeenCalledExactlyOnceWith({ silent: true });
    expect(h.setError).toHaveBeenLastCalledWith('Confirmed process status; persistence conflicted');
    expect(h.setActionNotice).toHaveBeenLastCalledWith(undefined);
    expect(h.reset).not.toHaveBeenCalled();
    expect(h.setBusy).toHaveBeenLastCalledWith(false);
  });
  it('does not reload a plain configuration conflict or a different panel', async () => {
    for (const h of [harness('debugger'), harness('workflows', { persistencePending: true })]) {
      await h.run();
      expect(h.loadPanel).not.toHaveBeenCalled();
      expect(h.reset).not.toHaveBeenCalled();
      expect(h.setActionNotice).toHaveBeenLastCalledWith(undefined);
    }
  });
});

describe('Workflows action acknowledgement', () => {
  function workflow(response: Response) {
    const h = harness('workflows', undefined, 'set-schedule');
    h.fetchPanel.mockResolvedValueOnce(response);

    return h;
  }

  it.each([
    ['empty', new Response(null, { status: 204 })],
    ['invalid JSON', new Response('{')],
    ['missing acknowledgement', Response.json({})],
    ['non-boolean acknowledgement', Response.json({ ok: 'true' })],
    ['null', Response.json(null)],
  ] as const)('rechecks state without announcing success or clearing the form for %s', async (_, response) => {
    const h = workflow(response);
    await expect(h.run()).resolves.toBe(false);
    expect(h.fetchPanel).toHaveBeenCalledOnce();
    expect(h.loadPanel).toHaveBeenCalledExactlyOnceWith({ silent: true });
    expect(h.setError).toHaveBeenLastCalledWith('baseChatAst.panel.workflowUnconfirmed');
    expect(h.setActionNotice).not.toHaveBeenCalledWith('success');
    expect(h.reset).not.toHaveBeenCalled();
    expect(h.window.dispatchEvent.mock.calls.map(([event]) => event.options.detail.ok)).toEqual([false]);
    expect(h.setBusy).toHaveBeenLastCalledWith(false);
  });

  it('retains the scheduler error on HTTP 503', async () => {
    const h = workflow(Response.json({ error: 'Scheduler unavailable' }, { status: 503 }));
    await expect(h.run()).resolves.toBe(false);
    expect(h.setError).toHaveBeenLastCalledWith('Scheduler unavailable');
    expect(h.setActionNotice).not.toHaveBeenCalledWith('success');
    expect(h.reset).not.toHaveBeenCalled();
    expect(h.loadPanel).not.toHaveBeenCalled();
  });

  it('announces success and refreshes after explicit acknowledgement', async () => {
    const h = workflow(Response.json({ ok: true }));
    await expect(h.run()).resolves.toBe(true);
    expect(h.setActionNotice).toHaveBeenLastCalledWith('success');
    expect(h.loadPanel).toHaveBeenCalledExactlyOnceWith({ silent: true });
    expect(h.window.dispatchEvent.mock.calls.map(([event]) => event.options.detail.ok)).toEqual([true]);
  });
});
