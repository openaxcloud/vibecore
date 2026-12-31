// Import the actual entrypoint's static dependency graph with the deployed tsx loader.
// Starting server.js itself also initializes billing plans in Postgres. CI tests that separately.
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { SourceTextModule } from 'node:vm';

if (process.getuid() === 0) throw new Error('Run as the final API image user');
const entry = pathToFileURL(resolve('dist/server.js'));
const module = new SourceTextModule(await readFile(entry, 'utf8'));
for (const specifier of module.dependencySpecifiers) {
  await import(specifier.startsWith('.') ? new URL(specifier, entry).href : specifier);
}
console.log('API_ENTRY_IMPORTS_OK');
