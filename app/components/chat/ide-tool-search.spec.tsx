/** @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { cleanup, fireEvent, render } from '@testing-library/react';
import React from 'react';
import ts from 'typescript';
import { afterEach, expect, it, vi } from 'vitest';
import { matchingIdeFiles, mobileToolResults } from './ide-tool-search';
import { resolveProjectEditorToolOpen } from './project-editor-tool-catalog';
import { chatEn, chatFr } from '~/lib/i18n/catalogs/chat';
import { mobileIdeTabsEn, mobileIdeTabsFr } from '~/lib/i18n/catalogs/mobile-ide-tabs';
import { IDE_ADDRESSABLE_PANELS, IDE_PANEL_ALIASES, ideMobileTarget } from '~/lib/ide/panel-registry';
import { ECODE_MOBILE_TOOLS, MOBILE_TOOL_TO_MANAGEMENT_PANEL } from '~/lib/mobile-ide-tabs';

vi.mock('~/utils/constants', () => ({ WORK_DIR: '/home/project' }));
afterEach(cleanup);

/*
 * Execute the original results markup and click handler. Stop at the shell's
 * navigation calls so no project, clipboard or workspace is needed.
 */
const source = readFileSync('app/components/chat/BaseChat.tsx', 'utf8');
const start = source.indexOf('const activateMobileTool = useCallback(');
const handler = source.slice(start, source.indexOf('const closeMobile', start)).split('\n      [')[0];

const first = source.indexOf(
  '<div className="bolt-mobile-more-scroll">',
  source.indexOf('data-testid="tools-search-input"'),
);

const list = source.slice(first, source.indexOf('</section>', first));

const compiled = ts.transpileModule(handler + '[]); return <>' + list + '</>', {
  compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022 },
}).outputText;

const paths = Array.from({ length: 150 }, (_, i) => '/home/project/src/item' + (i + 1) + '.ts');

it.each([mobileIdeTabsFr, mobileIdeTabsEn])('routes every mobile panel and a file found beyond page one', (labels) => {
  const tools = ECODE_MOBILE_TOOLS.map((item) => ({
    ...item,
    title: labels[item.titleKey as keyof typeof labels],
    description: labels[item.descriptionKey as keyof typeof labels],
  }));
  const actions = {
    setMobileIdePanel: vi.fn(),
    setProjectPanelSearchParam: vi.fn(),
    openWorkspacePanel: vi.fn(),
    openProjectFile: vi.fn(),
    closeMobileOverlays: vi.fn(),
    requestDeployPanelView: vi.fn(),
  };
  const results = (query: string) => {
    const bindings = {
      React,
      MobileReplitAgentIcon: () => null,
      MOBILE_TOOL_TO_MANAGEMENT_PANEL,
      resolveProjectEditorToolOpen,
      mobileTabsFocusRef: React.createRef<HTMLElement>(),
      mobileToolsFocusRef: {},
      mobilePanelsFocusRef: {},
      keyboardServiceTarget: {},
      visibleProjectFilePaths: paths,
      t: (key: string) => key,
      useCallback: (f: unknown) => f,
      activeMobileOpenTabId: 'editor',
      mobileToolsQuery: query,
      filteredMobileToolsSheetItems: mobileToolResults(tools, paths, query),
      ...actions,
    };
    return new Function(...Object.keys(bindings), compiled)(...Object.values(bindings));
  };

  const view = render(results(''));
  expect(view.getAllByRole('button')).toHaveLength(33);

  // Speech input must be able to target the complete visible text of each card.
  for (const { id, title, description } of tools) {
    const name = [title, description].filter(Boolean).join(' ');
    expect(view.getByRole('button', { name })).toBe(view.getByTestId('tool-item-' + id));
  }

  for (const id of IDE_ADDRESSABLE_PANELS) {
    vi.clearAllMocks();

    const button = view.getByTestId('tool-item-' + id);
    expect(button.tabIndex).toBe(0);
    fireEvent.click(button);

    const target = ideMobileTarget(id === 'domains' ? 'deployments' : id);
    expect(actions.setMobileIdePanel.mock.calls[0]?.[0], id).toBe(target.surface);

    if (target.servicePanel) {
      expect(actions.openWorkspacePanel.mock.calls[0][0]).toBe(target.servicePanel);
    }

    if (id === 'domains') {
      expect(actions.requestDeployPanelView).toHaveBeenCalledWith('domains');
    }

    expect(actions.closeMobileOverlays).toHaveBeenCalledOnce();
  }

  for (const [alias, id] of Object.entries(IDE_PANEL_ALIASES)) {
    view.rerender(results(alias));
    expect(view.getByTestId('tool-item-' + id)).toBeTruthy();
  }
  view.rerender(results('output'));
  fireEvent.click(view.getByTestId('tool-item-logs'));
  expect(actions.setProjectPanelSearchParam).toHaveBeenLastCalledWith('logs');
  view.rerender(results('ITEM21.ts'));
  fireEvent.click(view.getByRole('button', { name: /item21.ts/ }));
  expect(actions.openProjectFile).toHaveBeenCalledWith(paths[20], { preview: false });
  expect(actions.setProjectPanelSearchParam).toHaveBeenLastCalledWith('editor');
});

it('searches every path before limiting results', () => {
  expect(matchingIdeFiles(paths, 'ITEM150', 20)).toEqual([paths[149]]);
  expect(matchingIdeFiles(paths, 'ITEM', 20)).toHaveLength(20);
});

it.each([
  [chatFr, 'Rechercher', 'Rechercher des outils et des fichiers'],
  [chatEn, 'Search', 'Search for tools and files'],
] as const)('keeps a short mobile hint and the full search name in case %#', (labels, hint, name) => {
  const index = source.indexOf('data-testid="tools-search-input"');
  const input = source.slice(source.lastIndexOf('<input', index), source.indexOf('/>', index) + 2);

  const code = ts.transpileModule('return ' + input, {
    compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022 },
  }).outputText;

  const setMobileToolsQuery = vi.fn();
  const t = (key: keyof typeof labels) => labels[key];
  const field = new Function('React', 't', 'mobileToolsQuery', 'setMobileToolsQuery', code);
  const view = render(field(React, t, '', setMobileToolsQuery));
  const search = view.getByRole('searchbox', { name });

  expect(search.getAttribute('placeholder')).toBe(hint);
  fireEvent.change(search, { target: { value: 'database' } });
  expect(setMobileToolsQuery).toHaveBeenCalledWith('database');
});
