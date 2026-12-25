import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { detectServerRuntime } from './server-runtime-detect.js';

it('reads the plan and payload from the same archived source after workspace changes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'publication-source-'));
  try {
    function capture(version: string) {
      const scripts = { build: 'build-' + version, start: 'node app.js' };
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts }));
      writeFileSync(join(dir, 'app.js'), version);
      return execFileSync('tar', ['-czf', '-', '-C', dir, '.']);
    }
    const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
    const b = capture('B');
    const expected = digest(b);
    const c = capture('C');
    function inspect(bytes: Buffer) {
      if (digest(bytes) !== expected) throw new Error('source bytes changed');
      const read = (entry: string) => execFileSync('tar', ['-xzOf', '-', entry], { input: bytes });
      const topLevelFiles = execFileSync('tar', ['-tzf', '-'], { input: bytes })
        .toString()
        .split('\n')
        .map((name) => name.replace(/^\.\//, ''))
        .filter((name) => name && !name.includes('/'));
      return {
        plan: detectServerRuntime({ packageJson: read('./package.json').toString(), topLevelFiles }),
        payload: read('./app.js'),
      };
    }
    expect(inspect(b)).toMatchObject({ plan: { buildCommand: 'build-B' }, payload: Buffer.from('B') });
    expect(() => inspect(c)).toThrow('source bytes changed');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
