import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import React, { act } from 'react';
import { createRequire } from 'node:module';
const { JSDOM }: { JSDOM: new (html: string) => { window: Window & typeof globalThis } } = createRequire(
  import.meta.url,
)('jsdom');
import { PanelButton, PanelEmptyState, PanelInput } from '../../../app/components/project-ide/PanelPrimitives';
import { chatEn, chatFr } from '../../../app/lib/i18n/catalogs/chat';
import { baseChatAstEn, baseChatAstFr } from '../../../app/lib/i18n/catalogs/base-chat-ast';

// Standalone, offline DOM test. Only the presentation functions and JSX branches are compiled.
const dom = new JSDOM('<main></main>');
function forbidden(): never {
  throw Error('Unexpected action');
}
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  IS_REACT_ACT_ENVIRONMENT: true,
  fetch: forbidden,
});
Object.assign(dom.window, { fetch: forbidden, XMLHttpRequest: forbidden, WebSocket: forbidden });
const { createRoot } = await import('react-dom/client');
const source = readFileSync('app/components/chat/BaseChat.tsx', 'utf8');
const file = ts.createSourceFile('BaseChat.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const parts: string[] = [];
let alert = '',
  gate = '';
function visit(n: ts.Node) {
  if (ts.isFunctionDeclaration(n) && ['ProjectWorkflowsPanel', 'resolvedBaseChatLanguage'].includes(n.name?.text ?? ''))
    parts.push(n.getText(file));
  if (ts.isVariableDeclaration(n) && ['requiresHistoryRead', 'rendersEmptyStateActions'].includes(n.name.getText(file)))
    parts.push('const ' + n.getText(file) + ';');
  if (
    ts.isConditionalExpression(n) &&
    n.condition.getText(file) === 'error' &&
    n.whenTrue.getText(file).includes('chat.copy.retry_9f5cd8a2')
  )
    alert = n.getText(file);
  if (
    ts.isConditionalExpression(n) &&
    n.condition.getText(file).includes('requiresHistoryRead') &&
    n.whenFalse.getText(file).includes('<PanelErrorBoundary')
  ) {
    const other = n.whenFalse;
    assert(ts.isConditionalExpression(other));
    gate =
      n.getText(file).slice(0, other.whenFalse.getStart(file) - n.getStart(file)) +
      '<ProjectWorkflowsPanel data={payload.data} busy={busy} onSubmit={forbidden} />';
  }
  n.forEachChild(visit);
}
visit(file);
assert(alert && gate && parts.length === 4);
const program = ts.transpileModule(
  `function View({payload,error,busy}) {
const panel='workflows', projectId='fixture',slowLoad=false;
${parts.join('\n')}
return <>{${alert}}{${gate}}</> }
return View;`,
  { compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022 } },
).outputText;
const host = document.querySelector('main')!;
const root = createRoot(host);
const all = (selector: string) => Array.from(host.querySelectorAll(selector));
const one = (selector: string) => {
  const nodes = all(selector);
  assert.equal(nodes.length, 1, selector);
  return nodes[0];
};
const texts = (selector: string) => all(selector).map((e) => e.textContent);
const rows = [
  { id: 1, name: 'Zulu', isGenerated: false, enabled: false },
  { id: 2, name: 'Alpha', isGenerated: true, isRunButton: true, tasks: [{}], executionMode: 'parallel' },
  { id: 3, name: 'Beta', isGenerated: false, tasks: [{}, {}] },
];
for (const lang of ['fr', 'en']) {
  const fr = lang === 'fr';
  const messages: Record<string, string> = fr ? { ...chatFr, ...baseChatAstFr } : { ...chatEn, ...baseChatAstEn };
  function t(key: string, options?: { count?: number; status?: number }) {
    if (options?.count !== undefined) key += '_' + new Intl.PluralRules(lang).select(options.count);
    assert(Object.hasOwn(messages, key), key);
    return messages[key].replace('{count}', String(options?.count)).replace('{status}', String(options?.status));
  }
  const context = {
    React,
    useState: React.useState,
    PanelButton,
    PanelEmptyState,
    PanelInput,
    ConfirmSubmitForm: () => null,
    PhraseAvecCode: () => null,
    t,
    useTranslation: () => ({ t, i18n: { language: lang } }),
    forbidden,
    loadPanel: forbidden,
  };
  const View: React.ComponentType<{ payload: unknown; error?: string; busy: boolean }> = Function(
    ...Object.keys(context),
    program,
  )(...Object.values(context));
  function render(workflows: typeof rows, busy = false, error?: string) {
    const payload = error
      ? undefined
      : { status: workflows.length ? 'ready' : 'empty', data: { workflowsState: { workflows } } };
    act(() => root.render(React.createElement(View, { payload, error, busy })));
  }
  const names = () => texts('article strong');
  const empty = fr
    ? ['Aucun flux de travail d’agent.', 'Aucun flux de travail personnalisé.']
    : ['No agent workflows yet.', 'No custom workflows yet.'];
  render([]);
  assert.deepEqual(texts('h2'), empty);
  assert.deepEqual(names(), []);
  render(rows);
  assert.deepEqual(texts('h3'), [fr ? 'Flux de travail' : 'Workflows']);
  assert.deepEqual(
    texts('h4'),
    fr ? ['Flux de travail des agents', 'Mes flux de travail'] : ['Agent Workflows', 'My Workflows'],
  );
  assert.deepEqual(names(), ['Alpha', 'Beta', 'Zulu']);
  assert.deepEqual(texts('article em'), fr ? ['Bouton Exécuter', 'Généré'] : ['Run Button', 'Generated']);
  assert.deepEqual(
    texts('article small').slice(0, 2),
    fr ? ['1 tâche · Parallèle', '2 tâches · Séquentiel'] : ['1 task · Parallel', '2 tasks · Sequential'],
  );
  assert.equal(one('a').getAttribute('href'), '/docs');
  assert.equal(one('a').textContent, fr ? 'Configurer les flux de travail' : 'Configure workflows');
  assert.equal(one('[data-testid=new-workflow-button]').textContent, fr ? 'Nouveau flux de travail' : 'New Workflow');
  assert.equal(all('[data-testid=create-workflow-form],.bolt-project-workflow-details').length, 0);
  const runs = 'article form button';
  assert.deepEqual(texts(runs), Array(3).fill(fr ? 'Exécuter maintenant' : 'Run now'));
  assert.deepEqual(
    all(runs).map((b) => b.hasAttribute('disabled')),
    [false, false, true],
  );
  render(rows, true);
  assert.equal(all(runs + ':disabled').length, 3);
  render(rows);
  const input = one('[data-testid=search-workflows]') as HTMLInputElement;
  assert.equal(input.placeholder, fr ? 'Rechercher un flux de travail...' : 'Search for a workflow...');
  function search(value: string) {
    act(() => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
  }
  assert.equal(input.getAttribute('aria-label'), fr ? 'Rechercher un flux de travail' : 'Search for a workflow');
  const disclosure = 'article > header > button';
  assert.equal(all(disclosure + '[aria-expanded=false]').length, 3);
  const toggle = () => (one('[data-testid=workflow-item-1] > header > button') as HTMLButtonElement).click();
  act(toggle);
  assert.equal(one(disclosure + '[aria-expanded=true]').textContent, 'Zulu');
  assert.equal(all('.bolt-project-workflow-details').length, 1);
  act(toggle);
  assert.equal(all(disclosure + '[aria-expanded=false]').length, 3);
  assert.equal(all('.bolt-project-workflow-details').length, 0);
  search('LpH');
  assert.deepEqual(names(), ['Alpha']);
  assert.deepEqual(texts('h2'), []);
  search('BeT');
  assert.deepEqual(names(), ['Beta']);
  assert.deepEqual(texts('h2'), []);
  search('absent');
  assert.deepEqual(names(), []);
  assert.deepEqual(texts('h2'), [
    fr ? 'Aucun flux de travail ne correspond à votre recherche.' : 'No workflows match your search.',
  ]);
  assert.equal(all('[role=status]').length, 1);
  search(' Beta ');
  assert.deepEqual(names(), ['Beta']);
  assert.equal(all('[role=status]').length, 0);
  search('   ');
  assert.deepEqual(names(), ['Alpha', 'Beta', 'Zulu']);
  search('');
  assert.deepEqual(names(), ['Alpha', 'Beta', 'Zulu']);
  render([], false, t('baseChatAst.panel.loadFailedHttp', { status: 503 }));
  assert.equal(
    one('[role=alert] span').textContent,
    fr ? 'Impossible de charger le panneau de l’IDE (HTTP 503).' : 'The IDE panel could not be loaded (HTTP 503).',
  );
  assert.equal(one('button').textContent, fr ? 'Réessayer' : 'Retry');
  assert.equal(all('form,input,article,h2,[data-testid=workflows-panel]').length, 0);
  console.log(lang, 'OK');
}
act(() => root.unmount());
dom.window.close();
