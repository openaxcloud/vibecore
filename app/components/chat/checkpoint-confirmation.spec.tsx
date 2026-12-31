/** @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import type { ComponentType } from 'react';
import React from 'react';
import ts from 'typescript';
import { afterEach, expect, it, vi } from 'vitest';
import { getFinDeTourCopy } from '~/lib/i18n/catalogs/fin-de-tour';
import { FinDeTour } from './FinDeTour';
import { formaterLaDateDuPoint, ilYA, pointsDeRestaurationParMessage } from './fin-de-tour';

afterEach(cleanup);

// Exercise the real BaseChat opening, dialog and confirmation without mounting the IDE.
const source = readFileSync(__dirname + '/BaseChat.tsx', 'utf8');
function section(start: string, end: string) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  if (from < 0 || to <= from) {
    throw new Error(start);
  }

  return source.slice(from, to);
}

const template = `
return function Chat({projectId, currentWorkspaceId, currentAiConversationId, messages, projectSnapshots, language}) {
  const {useState, useRef, useCallback, useLayoutEffect, useMemo} = React;
  const projectIdeMode = true;
  const t = (key) => key;
  ${section('const [rollbackTarget,', 'const [rollbackBusy,')}
  const [rollbackBusy, setRollbackBusy] = useState(false);
  ${section('const pointsDeRestaurationParMessageId =', 'const ouvrirLesChangementsDuPoint =')}
  ${section('const confirmProjectRollback =', 'const headerPresence =')}
  capture(confirmProjectRollback);
  return <>
    <FinDeTour messageId="m" language={language} statistiques={{actions:0,lignesLues:0}}
      point={pointsDeRestaurationParMessageId.get('m') ?? null} onRollback={revenirAuPointDeRestauration} />
    ${section('{rollbackTarget && (', '\n      </div>\n    );')}
  </>;
}`;
const compiled = ts.transpileModule(template, {
  fileName: 'dialog.tsx',
  compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
}).outputText;

function openDialog(language: string) {
  const snapshot = {
    id: 'S',
    manifest: { checkpoint: { messageId: 'm', conversationId: 'A', commitMessage: 'First' } },
  };
  const props = {
    language,
    projectId: 'P',
    currentWorkspaceId: 'W',
    currentAiConversationId: 'A',
    messages: [{ id: 'm', role: 'assistant', content: 'answer' }],
    projectSnapshots: [snapshot],
  };
  const fetch = vi.fn().mockResolvedValue({ ok: true });
  const saveProjectIdeMemory = vi.fn();
  const reload = vi.fn();
  let confirm!: () => Promise<void>;
  const bindings = {
    React,
    FinDeTour,
    getFinDeTourCopy,
    formaterLaDateDuPoint,
    ilYA,
    pointsDeRestaurationParMessage,
    fetch,
    saveProjectIdeMemory,
    window: { location: { reload } },
    toast: { error: vi.fn() },
    describeSnapshotRestoreFailure: () => 'failed',
    capture: (handler: typeof confirm) => {
      confirm = handler;
    },
  };
  const Chat = new Function(...Object.keys(bindings), compiled)(...Object.values(bindings)) as ComponentType<
    typeof props
  >;
  const ui = render(<Chat {...props} />);
  fireEvent.click(ui.getByTestId('fin-de-tour-point'));
  fireEvent.click(ui.getByTestId('fin-de-tour-rollback'));
  const button = ui.getByTestId('rollback-confirm');
  expect(button.textContent).toBe(getFinDeTourCopy(language)['finDeTour.rollbackDialog.confirm']);
  const change = (patch: Partial<typeof props>) => ui.rerender(<Chat {...props} {...patch} />);

  return { ui, props, button, confirm, change, fetch, saveProjectIdeMemory, reload, snapshot };
}

for (const language of ['fr', 'en']) {
  it.each(['ambiguity', 'conversation', 'project', 'workspace', 'replacement', 'removed', 'duplicate', 'edited'])(
    language + ' closes a stale dialog and rejects delayed confirmation after %s',
    async (reason) => {
      const { ui, props, button, confirm, change, fetch, saveProjectIdeMemory, reload, snapshot } =
        openDialog(language);
      const next = { ...snapshot, id: 'S2' };
      const changes: Record<string, Partial<typeof props>> = {
        ambiguity: { projectSnapshots: [snapshot, next] },
        conversation: { currentAiConversationId: 'B' },
        project: { projectId: 'Q' },
        workspace: { currentWorkspaceId: 'X' },
        replacement: { projectSnapshots: [next] },
        removed: { messages: [] },
        duplicate: { messages: [...props.messages, ...props.messages] },
        edited: { messages: [{ ...props.messages[0], content: 'different' }] },
      };

      change(changes[reason]);
      fireEvent.click(button);
      await act(async () => {
        await confirm();
      });
      expect(fetch).not.toHaveBeenCalled();
      expect(saveProjectIdeMemory).not.toHaveBeenCalled();
      expect(reload).not.toHaveBeenCalled();
      expect(ui.queryByTestId('rollback-dialog')).toBeNull();
      change({});
      expect(ui.queryByTestId('rollback-dialog')).toBeNull();
    },
  );

  it(language + ' checks the actual candidates again even without a rerender', () => {
    const { ui, props, snapshot, button, fetch, saveProjectIdeMemory } = openDialog(language);

    props.projectSnapshots.push({ ...snapshot, id: 'S2' });
    fireEvent.click(button);
    expect(fetch).not.toHaveBeenCalled();
    expect(saveProjectIdeMemory).not.toHaveBeenCalled();
    expect(ui.queryByTestId('rollback-dialog')).toBeNull();
  });

  it(language + ' rejects the old callback after cancellation and reopening the same target', async () => {
    const { ui, confirm, fetch, saveProjectIdeMemory } = openDialog(language);

    fireEvent.click(ui.getByTestId('rollback-cancel'));
    fireEvent.click(ui.getByTestId('fin-de-tour-rollback'));
    await act(async () => {
      await confirm();
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(saveProjectIdeMemory).not.toHaveBeenCalled();
    expect(ui.getByTestId('rollback-dialog')).toBeTruthy();
  });

  it(language + ' preserves memory when the server refuses the restore', async () => {
    const { button, fetch, saveProjectIdeMemory, reload } = openDialog(language);

    fetch.mockResolvedValue({ ok: false, status: 409, json: async () => ({}) });
    await act(async () => {
      fireEvent.click(button);
    });
    expect(fetch).toHaveBeenCalledOnce();
    expect(saveProjectIdeMemory).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });

  it(language + ' confirms the unchanged association once, only saving memory after success', async () => {
    const { button, props, fetch, saveProjectIdeMemory, reload, change, confirm } = openDialog(language);
    let finish!: (value: { ok: boolean }) => void;
    fetch.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    change({ projectSnapshots: structuredClone(props.projectSnapshots), messages: structuredClone(props.messages) });
    fireEvent.click(button);
    await act(async () => {
      void confirm();
    });
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0][0]).toBe('/api/projects/P/ide-panel/snapshots');
    expect(fetch.mock.calls[0][1].body.get('snapshotId')).toBe('S');
    expect(saveProjectIdeMemory).not.toHaveBeenCalled();
    finish({ ok: true });
    await waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(saveProjectIdeMemory).toHaveBeenCalledOnce();
    expect(saveProjectIdeMemory).toHaveBeenCalledWith(
      'P',
      expect.objectContaining({
        chat: expect.objectContaining({ messages: props.messages }),
      }),
      'W',
    );
  });

  it(language + ' does not replace memory if the project changed during the request', async () => {
    const { button, change, fetch, saveProjectIdeMemory, reload } = openDialog(language);
    let finish!: (value: { ok: boolean }) => void;
    fetch.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    fireEvent.click(button);
    expect(fetch).toHaveBeenCalledOnce();
    change({ projectId: 'Q' });
    await act(async () => {
      finish({ ok: true });
    });
    expect(saveProjectIdeMemory).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });
}
