/** @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, render } from '@testing-library/react';
import React from 'react';
import ts from 'typescript';
import { afterEach, expect, it } from 'vitest';
import { chatEn, chatFr } from '~/lib/i18n/catalogs/chat';

afterEach(cleanup);

// Exercise the actual panel attributes and selects without starting a workspace.
const source = readFileSync(join(__dirname, 'BaseChat.tsx'), 'utf8');
const tree = ts.createSourceFile('BaseChat.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

let inactive = '';
let agentAttributes = '';

const sharing: string[] = [];

function visit(node: ts.Node) {
  if (ts.isVariableDeclaration(node) && node.name.getText(tree) === 'inactiveMobileAgent') {
    inactive = node.getText(tree);
  }

  if (ts.isJsxOpeningElement(node) && node.attributes.getText(tree).includes('data-testid="ide-agent-panel"')) {
    agentAttributes = node.attributes.properties
      .filter(ts.isJsxSpreadAttribute)
      .map((p) => p.getText(tree))
      .join(' ');
  }

  if (ts.isJsxElement(node) && node.openingElement.tagName.getText(tree) === 'select') {
    const form = node.parent;

    if (ts.isJsxElement(form) && /name="intent" value="(share-link|ai-sharing)"/.test(form.getText(tree))) {
      sharing.push(node.getText(tree));
    }
  }

  ts.forEachChild(node, visit);
}

visit(tree);

const compiled = ts.transpileModule(
  `const ${inactive}; return <><div data-testid="agent" ${agentAttributes} />${sharing.join('')}</>;`,
  { compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022 } },
).outputText;

const controls = new Function(
  'React',
  'projectIdeMode',
  'useMobileIde',
  'mobilePanel',
  't',
  'aiConversation',
  compiled,
);

function surface(compact: boolean, panel: string, copy: Record<string, string>, mode?: string) {
  return controls(React, true, compact, panel, (key: string) => copy[key], { mode }) as React.ReactElement;
}

it('removes inert when returning to Agent or displaying simultaneous desktop panels', () => {
  const view = render(surface(true, 'deploy', chatFr));
  const agent = view.getByTestId('agent');
  expect(agent.hasAttribute('inert')).toBe(true);

  view.rerender(surface(true, 'chat', chatFr));
  expect(agent.hasAttribute('inert')).toBe(false);
  view.rerender(surface(true, 'deploy', chatFr));
  expect(agent.hasAttribute('inert')).toBe(true);
  view.rerender(surface(false, 'deploy', chatFr));
  expect(agent.hasAttribute('inert')).toBe(false);
});

it.each([chatFr, chatEn])('names both sharing controls without changing their values', (copy) => {
  const view = render(surface(true, 'deploy', copy));
  const link = view.getByRole<HTMLSelectElement>('combobox', { name: copy['chat.sharing.linkAccess'] });
  const ai = view.getByRole<HTMLSelectElement>('combobox', { name: copy['chat.sharing.aiMode'] });
  expect([link.name, link.value]).toEqual(['roleKey', 'viewer']);
  expect(Array.from(link.options, (option) => option.value)).toEqual(['viewer', 'member']);
  expect([ai.name, ai.value]).toEqual(['mode', 'comment']);
  expect(Array.from(ai.options, (option) => option.value)).toEqual(['read-only', 'comment', 'pair-programming']);
  view.unmount();

  const existing = render(surface(false, 'deploy', copy, 'read-only'));
  expect(existing.getByRole<HTMLSelectElement>('combobox', { name: copy['chat.sharing.aiMode'] }).value).toBe(
    'read-only',
  );
});
