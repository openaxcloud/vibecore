// Offline regression checks. No application startup, requests or form submissions.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const local = require('node:module').createRequire(process.cwd() + '/package.json');
const ts = local('typescript');
const React = local('react');
const { renderToStaticMarkup } = local('react-dom/server');
const { JSDOM } = local('jsdom');
const read = (path) => readFileSync('app/' + path, 'utf8');
function extract(source, scope = {}) {
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
  }).outputText;
  const result = {};
  new Function('exports', ...Object.keys(scope), output)(result, ...Object.values(scope));
  return result;
}
const catalogs = ['chat', 'settings', 'base-chat-ast'].map((name) =>
  extract(read('lib/i18n/catalogs/' + name + '.ts').replace(/^import .*$/m, '')),
);
const { extensionDomainLabel } = extract(read('components/project-ide/extension-domain-label.ts'));
const source = read('components/chat/BaseChat.tsx').match(/function ProjectExtensionsPanel\([\s\S]*?\n}/)[0];
const entry = { id: 'a', name: 'Alpha', slug: 'alpha', domain: 'DATABASES', author: 'Demo', installCount: 1 };
const record = { id: 'b', catalogEntry: entry, enabled: false };
for (const lang of ['fr', 'en']) {
  const fr = lang === 'fr';
  const copy = Object.assign(
    {},
    ...catalogs.map((c, i) => c[['chat', 'settings', 'baseChatAst'][i] + (fr ? 'Fr' : 'En')]),
  );
  function t(key, vars = {}) {
    if ('count' in vars) key += '_' + new Intl.PluralRules(lang).select(vars.count);
    assert.ok(copy[key], key);
    return copy[key].replace(/{(\w+)}/g, (_, name) => vars[name]);
  }
  const { ProjectExtensionsPanel } = extract('export ' + source, {
    React,
    useState: React.useState,
    extensionDomainLabel,
    resolvedBaseChatLanguage: () => lang,
    useTranslation: () => ({ t, i18n: {} }),
    PanelButton: 'button',
    PanelInput: 'input',
    FilterChip: ({ label }) => label,
    PanelEmptyState: ({ title }) => title,
  });
  function render(mcpCatalog, mcpInstalls = [], busy = false, envVars = []) {
    const html = renderToStaticMarkup(
      React.createElement(ProjectExtensionsPanel, {
        data: { mcpCatalog, mcpInstalls, envVars },
        busy,
        onSubmit: () => assert.fail('submission'),
      }),
    );
    return new JSDOM(html).window.document;
  }
  const buttons = (doc) => [...doc.querySelectorAll('button')].map((b) => [b.textContent, b.disabled]);
  const available = render([entry]);
  assert.deepEqual(buttons(available), [[fr ? 'Installer' : 'Install', false]]);
  assert.ok(available.body.textContent.includes(fr ? 'Bases de données' : 'databases'));
  const pending = render([entry], [], true);
  assert.ok(pending.querySelector('form.invisible button:disabled'));
  assert.equal(pending.querySelector('.bolt-project-extensions-summary'), null);
  assert.ok(!pending.body.textContent.includes(t('chat.copy.noExtensionsInstalledYetInstallOne_d6597fc4')));
  for (const enabled of [false, true]) {
    const data = [{ ...record, enabled }];
    const doc = render([entry], data);
    assert.deepEqual(buttons(doc), [
      [enabled ? (fr ? 'Désactiver' : 'Disable') : fr ? 'Activer' : 'Enable', false],
      [fr ? 'Supprimer' : 'Remove', false],
      [fr ? 'Installé' : 'Installed', true],
    ]);
    assert.equal(
      doc.querySelector('em').textContent,
      enabled ? (fr ? 'Activé' : 'Enabled') : fr ? 'Désactivé' : 'Disabled',
    );
    assert.equal(render([entry], data, true).querySelector('button:enabled'), null);
  }
  const legacy = render([], [], false, [{ key: 'VIBECORE_EXTENSIONS', value: 'Legacy' }]);
  assert.ok(
    legacy
      .querySelector('.bolt-project-extension-legacy-note')
      .textContent.includes(fr ? 'lecture seule' : 'read-only'),
  );
  assert.equal(legacy.querySelector('form'), null);
  const empty = render([]);
  assert.equal(empty.querySelector('form'), null);
  assert.ok(!empty.body.textContent.includes(t('chat.copy.installMcpServersToExtendThe_2040a281')));
  assert.doesNotMatch(empty.body.textContent, /Installez-en|Install one/);
  assert.equal(available.querySelector('em').textContent, fr ? '1 installation' : '1 install');
  for (const key of ['noExtensionsInstalledYetInstallOne_d6597fc4', 'theMcpMarketplaceCatalogIsEmpty_be25c277']) {
    const message = t('chat.copy.' + key);
    assert.ok(empty.body.textContent.includes(message));
    console.log(lang, message);
  }
  const two = render([entry], [record, { id: 'c', alias: 'Beta', enabled: true }]);
  const summary = [...two.querySelectorAll('header .bolt-project-extensions-summary > *')]
    .map((e) => e.textContent)
    .join(' ');
  assert.equal(summary, fr ? '2 extensions installées' : '2 extensions installed');
  console.log(lang, available.querySelector('em').textContent, summary);
}
