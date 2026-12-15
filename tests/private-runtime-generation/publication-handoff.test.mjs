import { test } from 'vitest';
import assert from 'node:assert/strict';
import { correlatePublication, requirePublicationAuthority } from './publication-handoff.ts';

const saved = { project: 'p', workspace: 'w', path: 'src/app.ts', sha256: 'a'.repeat(64) };
const url = 'https://d-b.staging.sample.org';
const row = { ...saved, id: 'b', status: 'READY', url };
const check = (rows = [row], reopened = saved, copied = url, approved = url) =>
  correlatePublication(saved, reopened, ['a'], rows, copied, approved);

test('disabled by default and explicitly disabled', () => {
  requirePublicationAuthority(undefined);
  requirePublicationAuthority('0');
});
test('opt-in and unknown modes fail closed', () => {
  assert.throws(() => requirePublicationAuthority('1'), /unattested/);
  assert.throws(() => requirePublicationAuthority('yes'), /Invalid/);
});
test('same reopened bytes and single new release only establish correlation', () => {
  assert.equal(check().publishedContent, 'not_observed');
});
for (const [name, run] of Object.entries({
  stale: () => check([{...row,id:'a'}]),
  ambiguous: () => check([row,{...row,id:'c'}]),
  project: () => check([{...row,project:'q'}]),
  workspace: () => check([{...row,workspace:'z'}]),
  pending: () => check([{...row,status:'BUILDING'}]),
  revision: () => check([row], {...saved,sha256:'b'.repeat(64)}),
  path: () => check([row], {...saved,path:'other'}),
  clipboard: () => check([row],saved,url+'/'),
  origin: () => check([row],saved,url,'https://other.sample.org'),
  loopback: () => {const local='https://d-b.localhost';check([{...row,url:local}],saved,local,local);},
})) test(name, () => assert.throws(run));
