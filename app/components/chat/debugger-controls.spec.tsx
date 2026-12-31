// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import React, { useEffect, useState } from 'react';
import ts from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as runtimeLog from '~/lib/ide/runtime-log-line';

/*
 * Render the actual panel declaration with controlled leaf components and data.
 * This is isolated component coverage, not a production/browser recipe.
 */
const source = readFileSync('app/components/chat/BaseChat.tsx', 'utf8');
const tree = ts.createSourceFile('BaseChat.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

const panel = tree.statements.find(
  (node): node is ts.FunctionDeclaration =>
    ts.isFunctionDeclaration(node) && node.name?.text === 'ProjectDebuggerPanel',
)!;
const live = {
  workspaceStatus: { id: 'ws1' },
  previews: [{ port: 5173, ready: true, serving: true }],
  previewStoppedByUser: false,
};
const bindings = {
  ...runtimeLog,
  workbenchStore: live,
  useStore: (value: unknown) => value,
  React,
  useEffect,
  useState,
  useTranslation: () => ({ t: (key: string) => key, i18n: {} }),
  resolvedBaseChatLanguage: () => 'en',
  formatBaseChatAstNumber: (_language: string, value: number) => String(value),
  formatBaseChatAstDateTime: (_language: string, value: string) => value,
  platformStateLabel: (_t: unknown, value: string) => value,
  PanelButton: ({ variant: _variant, size: _size, ...props }: any) => <button {...props} />,
  PanelSectionTitle: ({ children }: any) => <h3>{children}</h3>,
  PanelInput: (props: any) => <input {...props} />,
  PanelRows: ({ rows, empty }: any) => (
    <div>
      {rows.length
        ? rows.map(([name, value]: string[]) => (
            <p key={name}>
              {name}: {value}
            </p>
          ))
        : empty}
    </div>
  ),
  codeExample: (value: string) => value,
};
const compiled = ts.transpileModule(`return (${panel.getText(tree)});`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
}).outputText;

const Panel = new Function(...Object.keys(bindings), compiled)(...Object.values(bindings));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function mount(status: string, adapter = 'node-inspector', reload?: (options?: { silent?: boolean }) => void) {
  const onSubmit = vi.fn((event: React.FormEvent<HTMLFormElement>) => event.preventDefault());
  render(
    <Panel
      busy={false}
      reload={reload}
      onSubmit={onSubmit}
      data={{
        debuggerState: {
          sessions: [
            {
              id: 'fixture',
              name: 'Fixture',
              adapter,
              status,
              callStack: [{ name: 'calculate', file: 'fixture.js', line: 3, column: 1 }],
              variables: [{ name: 'answer', value: '42' }],
              watchValues: [{ expression: 'answer', value: '42' }],
            },
          ],
          watches: [{ id: 'watch', expression: 'answer' }],
        },
      }}
    />,
  );

  return onSubmit;
}

describe('Actual debugger panel with controlled data', () => {
  it.each(['starting', 'unknown', 'paused', 'stopped', 'exited', 'failed', 'timeout'])(
    'does not prompt users to pause a %s Node session',
    (status) => {
      mount(status);
      expect(screen.queryByText('chat.debugger.connected')).toBeNull();
    },
  );

  it('keeps the connected prompt while Node is running', () => {
    mount('running');
    expect(screen.getByText('chat.debugger.connected')).toBeTruthy();
  });

  it('labels the selected Node program as debugging and command configurations as ordinary processes', () => {
    render(
      <Panel
        busy={false}
        onSubmit={() => undefined}
        data={{
          debuggerState: {
            launchConfigs: [
              { id: 'node', name: 'Node program', type: 'node', program: 'server.js', command: '' },
              { id: 'command', name: 'Command', type: 'node', command: 'npm run dev' },
            ],
          },
        }}
      />,
    );
    expect(screen.getByRole('button', { name: 'chat.debugger.startNode' })).toBeTruthy();
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'command' } });
    expect(screen.getByRole('button', { name: 'chat.copy.startDebugging_94a77e4e' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'chat.debugger.startNode' })).toBeNull();
  });

  it('submits step and Stop for a paused Node session and renders real snapshot rows', () => {
    const submit = mount('paused');
    const step = screen.getByRole('button', { name: 'baseChatAst.debugger.stepOver' }) as HTMLButtonElement;
    expect(step.disabled).toBe(false);
    fireEvent.click(step);
    expect(submit).toHaveBeenCalledOnce();
    expect(new FormData(step.form!).get('intent')).toBe('step-over');
    expect(new FormData(step.form!).get('sessionId')).toBe('fixture');
    expect((screen.getByRole('button', { name: 'chat.copy.stop_9e253470' }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByText('calculate: fixture.js:3:1')).toBeTruthy();
    expect(screen.getByText('answer: 42')).toBeTruthy();
    expect(screen.getByText('answer = 42')).toBeTruthy();
  });
  it('offers Pause while running and disables step until paused', () => {
    mount('running');
    expect((screen.getByRole('button', { name: 'chat.debugger.pause' }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole('button', { name: 'baseChatAst.debugger.stepOver' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });
  it('polls live state silently without replacing the action form', () => {
    vi.useFakeTimers();

    const reload = vi.fn();
    mount('running', 'node-inspector', reload);

    const pause = screen.getByRole('button', { name: 'chat.debugger.pause' });
    vi.advanceTimersByTime(2000);
    expect(reload).toHaveBeenCalledExactlyOnceWith({ silent: true });
    expect(screen.getByRole('button', { name: 'chat.debugger.pause' })).toBe(pause);
  });
  it('keeps unknown sessions stop-only and polls for an authoritative event', () => {
    vi.useFakeTimers();

    const reload = vi.fn();
    mount('unknown', 'node-inspector', reload);

    for (const name of [
      'chat.debugger.pause',
      'baseChatAst.debugger.continue',
      'baseChatAst.debugger.stepOver',
      'baseChatAst.debugger.stepInto',
      'baseChatAst.debugger.stepOut',
    ]) {
      expect((screen.getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(true);
    }
    expect((screen.getByRole('button', { name: 'chat.copy.stop_9e253470' }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByText('calculate: fixture.js:3:1')).toBeNull();
    vi.advanceTimersByTime(2000);
    expect(reload).toHaveBeenCalledExactlyOnceWith({ silent: true });
  });
  it('does not advertise step controls for ordinary tracked commands', () => {
    mount('running', 'tracked-runtime-command');
    expect((screen.getByRole('button', { name: 'chat.debugger.pause' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'baseChatAst.debugger.stepOver' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });
});

describe('Debugger distinguishes preview history from present signals', () => {
  function history(workspaceId = 'ws1') {
    const message = (event: string, port = 5173) =>
      JSON.stringify({ level: 'error', service: 'workspace-agent', event, port, error: 'fetch failed' });
    const logs = [
      { timestampSource: 'source', timestamp: '2026-06-01T10:55:22Z', message: message('preview.proxy.unreachable') },
      { timestampSource: 'unknown', receivedAt: '2026-06-01T10:56:22Z', message: message('build.failed') },
      { message: message('preview.proxy.unreachable', 4000) },
    ];

    return render(<Panel data={{ workspaceId, runtimeLogs: { logs } }} />);
  }

  it('keeps all errors and their source times without reclassifying another port or build', () => {
    const { container } = history();
    expect(container.querySelectorAll('[data-level="error"]')).toHaveLength(3);
    expect(screen.getByText(/build.failed/)).toBeTruthy();
    expect(container.querySelectorAll('time')).toHaveLength(1);
    expect(container.querySelector('time')?.dateTime).toBe('2026-06-01T10:55:22Z');
    expect(screen.getAllByText('chat.debugger.portServing')).toHaveLength(1);
    expect(screen.getAllByText('chat.debugger.portUnknown')).toHaveLength(1);
  });

  it('never treats a different workspace as evidence', () => {
    history('ws2');
    expect(screen.queryByText('chat.debugger.portServing')).toBeNull();
    expect(screen.getAllByText('chat.debugger.portUnknown')).toHaveLength(2);
  });

  it('keeps a negative observation and prioritizes explicit Stop', () => {
    try {
      live.previews[0].serving = false;
      history();
      expect(screen.getByText('chat.debugger.portUnavailable')).toBeTruthy();
      cleanup();
      live.previewStoppedByUser = true;
      history();
      expect(screen.getAllByText('chat.debugger.previewStopped')).toHaveLength(2);
      expect(screen.queryByText('chat.debugger.portServing')).toBeNull();
    } finally {
      live.previewStoppedByUser = false;
      live.previews[0].serving = true;
    }
  });
});

it.each([
  'preview.proxy.unreachable port 5173',
  '{"service":"workspace-agent","event":"preview.proxy.unreachable","port":5173,',
  '{"service":"other","event":"preview.proxy.unreachable","port":5173}',
  '{"service":"workspace-agent","event":"preview.proxy.unreachable","port":65536}',
  '{"service":"workspace-agent","event":"preview.proxy.unreachable","port":"5173"}',
])('does not infer a live preview from unrelated or incomplete data: %s', (message) => {
  expect(runtimeLog.unreachablePreviewPort(message)).toBeUndefined();
});
