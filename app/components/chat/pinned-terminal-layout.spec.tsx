/** @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { cleanup, fireEvent, render } from '@testing-library/react';
import React from 'react';
import ts from 'typescript';
import { afterEach, expect, it, vi } from 'vitest';
import { clampTerminalHeight, terminalDragHeight } from './pinned-terminal-layout';

afterEach(cleanup);

// Exercise the owner button itself, keeping runtime and panel dispatch local.
const source = readFileSync('app/components/chat/BaseChat.tsx', 'utf8');
const marker = source.indexOf('bolt-project-statusbar-logs bolt-project-statusbar-tier-secondary');
const button = source.slice(source.lastIndexOf('<button', marker), source.indexOf('</button>', marker) + 9);

const body = ts.transpileModule('return (' + button + ');', {
  compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022 },
}).outputText;

it.each([
  [false, false, 'openBottomTerminal', 'output'],
  [false, true, 'setTerminalBottomOpen', false],
  [true, false, 'activateMobileTool', 'logs'],
] as const)('routes Logs on mobile=%s showing=%s', (useMobileIde, showingPinnedLogs, expected, value) => {
  const actions = { openBottomTerminal: vi.fn(), setTerminalBottomOpen: vi.fn(), activateMobileTool: vi.fn() };

  const bindings = {
    React,
    t: (key: string) => key,
    useMobileIde,
    showingPinnedLogs,
    workspaceLogs: ['fixture'],
    ...actions,
  };

  const view = render(new Function(...Object.keys(bindings), body)(...Object.values(bindings)));
  fireEvent.click(view.getByRole('button'));
  expect(actions[expected]).toHaveBeenCalledWith(value);
  expect(Object.values(actions).flatMap((fn) => fn.mock.calls)).toHaveLength(1);
});

it('preserves restored preferences but caps a drag at forty percent of available height', () => {
  expect(clampTerminalHeight(720)).toBe(720);
  expect(terminalDragHeight(720, 620)).toBe(248);
  expect(terminalDragHeight(248 - 40, 620)).toBe(208);
  expect(terminalDragHeight(-30, 620)).toBe(120);
  expect(clampTerminalHeight(Number.NaN)).toBe(420);
});
