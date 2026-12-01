import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it('launches the renderer CLI from its declared package bin without a router command shim', () => {
  const root = mkdtempSync(join(tmpdir(), 'desktop renderer '));
  try {
    const manifest = JSON.parse(readFileSync('package.json', 'utf8'));
    const dev = JSON.parse(readFileSync('node_modules/@react-router/dev/package.json', 'utf8'));
    const dir = join(root, 'node_modules', '@react-router', 'dev');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, dev.bin['react-router']), 'console.log(JSON.stringify(process.argv.slice(2)))');
    const command = manifest.scripts['electron:build:renderer'];
    const result = spawnSync(command, {
      cwd: root,
      shell: true,
      encoding: 'utf8',
    });
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(['build', '--config', 'vite-electron.config.ts']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
