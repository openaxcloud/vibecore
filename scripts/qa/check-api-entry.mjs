/*
 * Import the actual entrypoint's static dependency graph with the deployed tsx loader.
 * Starting server.js itself also initializes billing plans in Postgres. CI tests that separately.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

import { pathToFileURL } from 'node:url';
import { SourceTextModule } from 'node:vm';

if (process.getuid() === 0) {
  throw new Error('Run as the final API image user');
}

const entry = pathToFileURL(resolve('dist/server.js'));
const module = new SourceTextModule(await readFile(entry, 'utf8'));

for (const specifier of module.dependencySpecifiers) {
  await import(specifier.startsWith('.') ? new URL(specifier, entry).href : specifier);
}

/*
 * The migration Job overrides CMD. Exercise its other entry point after pruning,
 * as the image user and with networking disabled by node-service.Dockerfile.
 */
const databasePackage = createRequire(import.meta.url).resolve('@vibecore/database/package.json');
const database = dirname(databasePackage);
createRequire(databasePackage).resolve('prisma/build/index.js');

const probe = spawnSync(process.execPath, ['./scripts/preflight-schedule.mjs', database], {
  env: { DATABASE_URL: 'invalid://synthetic.invalid/fixture' },
  encoding: 'utf8',
});
assert.equal(probe.status, 1);
assert.equal(probe.stdout, '');
assert.equal(probe.stderr.trim(), '0097 preflight refused: target');
console.log('API_ENTRY_IMPORTS_OK');
