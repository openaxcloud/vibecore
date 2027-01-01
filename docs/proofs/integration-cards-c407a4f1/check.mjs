// Run from repository root with Node. Only the reviewed, trusted candidate.
import { readFileSync } from 'node:fs';
const read = path => readFileSync(path, 'utf8');
const base = read('app/components/chat/BaseChat.tsx');
const route = read('app/routes/api.projects.$projectId.ide-panel.$panel.ts');
const copy = ['chat', 'base-chat-ast', 'api-runtime-routes'].map(name =>
  read('app/lib/i18n/catalogs/' + name + '.ts')).join('\n');

function check(condition, message) {
  if (!condition) throw Error(message);
}
function capture(src, pattern) {
  const m = pattern.exec(src);
  check(m, String(pattern));
  return m[1];
}
const panel = base.split('function ProjectIntegrationsPanel(')[1].split('\nfunction ')[0];
const providers = ['github','gitlab','vercel'];
check(panel.includes("const accountProviders = ['github', 'gitlab', 'vercel'];"), 'account IDs');
check(/accountProviders\.includes\(selected.id\) && \(\s*<div[^>]*>\s*<a[^>]*href="\/settings\/connections"/.test(panel), 'account link');
check(/selected.id === 'github' \? \(\s*<IntegrationGithubVerification/.test(panel), 'dedicated branch');
check(panel.includes('disabled={busy || !syncAvailable}'), 'sync guard');
check(route.includes("integrationSync: { available: false, code: 'INTEGRATION_SYNC_UNAVAILABLE' }"), 'sync capability');
const defs = capture(base,/const INTEGRATION_CATALOG = (\[[\s\S]*?\]) as const/);
const cards = [...defs.matchAll(/\[\s*'([^']+)',\s*'[^']+',\s*'([^']+)'/g)]
  .filter(([,id])=>!providers.includes(id));
check(new Set(cards.map(m=>m[1])).size === 29 && cards.length === 29, 'project catalog');
const detail = capture(panel,/!accountProviders.includes\(selected.id\) \? \(([\s\S]*?)\) : \(/);
check(!/<a |<ul|integrationPermissions/.test(detail) && detail.includes("integrations.projectOnly'") &&
  detail.includes("integrations.projectOnlyDetail'"), 'information only');
check(/type="button"\s+size="sm"\s+onClick=\{\(\) => setSelectedIntegrationId\(item.id\)\}/.test(panel), 'open only');
const configured = new Function('id','integrationState','return ' +
  capture(panel,/configured: (id !== 'github' .*),/));
const label = new Function('item','accountProviders','t','return ' +
  capture(panel,/\{(item.configured\s+\? t\('chat.copy.manage_[^}]+)\}/));
const status = new Function('selected','t','return ' +
  capture(panel,/t\('baseChatAst.common.status'\),\s*(selected.configured[^,]+),/));
const formLabel = new Function('selected','t','return ' +
  capture(panel,/\{(selected.configured \? t\('chat.copy.remove_[^}]+)\}/));
check(panel.includes('item.configured && <em data-status="idle">{t(\'baseChatAst.integrations.syncUnverified\')}</em>'), 'unverified badge');
check(panel.includes("value={selected.configured ? 'disconnect' : 'connect'}"), 'form intent');
const save = new Function('state','integrationId','intent','body',
  capture(route,/(state.integrations\[integrationId\] = \{[\s\S]*?\n      \};)/));
const sync = new Function('state','intent','body','copy','json',
  capture(route,/(if \(intent === 'sync'\) \{[\s\S]*?INTEGRATION_SYNC_UNAVAILABLE[\s\S]*?\n    \})/));
for (const [index, language] of ['en','fr'].entries()) {
  const fr = language === 'fr';
  function t(key) {
    const values = [...copy.matchAll(new RegExp("'" + key.replaceAll('.', '\\.') + String.raw`':\s*(['"])(.*?)\1,`, 'g'))];
    check(values.length===2, key);
    return values[index][2];
  }
  check(t('baseChatAst.integrations.projectOnly') === (fr?'Configuration du projet uniquement':'Project settings only'), language);
  check((fr?/ne connecte aucun compte.*indisponible ici/:/does not connect an account.*unavailable here/)
    .test(t('baseChatAst.integrations.projectOnlyDetail')), language);
  for (const [,id,description] of cards) {
    check(!/^(send |connect |sync |envoyez |connectez |synchronisez )/i.test(t(description)),id);
    const state = { integrations: {} };
    function verify(map, expected) {
      const item = {id, configured: configured(id,map)};
      check(item.configured === expected, id);
      check(label(item,providers,t) === (expected ? (fr?'Gérer':'Manage') : (fr?'Configurer':'Configure')),id);
      check(formLabel(item,t) === (expected ? (fr?'Supprimer':'Remove') : (fr?'Enregistrer':'Save')),id);
      check(status(item,t) === (expected ? (fr?'Non vérifiée':'Unverified') : (fr?'Non connecté':'Not connected')),id);
    }
    verify({},false);
    verify({[id]:{connected:true,status:'active'}},true);
    verify({[id]:{configured:false,connected:true}},false);
    save(state,id,'connect',{organization:'fixture'});
    const saved = state.integrations[id];
    check(saved.connected===false && saved.status==='unverified' && !saved.lastSync,id);
    verify(state.integrations,true);
    const before = JSON.stringify(state);
    const result = sync(state,'sync',{integrationId:id},{'apiRuntime.panel.integrationSyncUnavailable':
      t('apiRuntime.panel.integrationSyncUnavailable')},(data,init)=>({data,...init}));
    check(result.status===503 && result.data.ok===false && result.data.code==='INTEGRATION_SYNC_UNAVAILABLE',id);
    check((fr?/indisponible.*Aucune synchronisation/:/unavailable.*No synchronization/).test(result.data.error),id);
    check(JSON.stringify(state)===before && !result.data.connected,id);
  }
  console.log(language, cards.length, 'project cards checked');
}
