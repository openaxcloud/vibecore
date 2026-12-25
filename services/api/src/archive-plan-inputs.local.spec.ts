import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertLockPublishable, ECODE_LOCK_FILENAME, parseEcodeLock } from '@vibecore/k8s-client';
import { expect, it } from 'vitest';
import { detectServerRuntime } from './server-runtime-detect.js';

const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

function fixturePlan(archive: Buffer, expected: string) {
  if (digest(archive) !== expected) throw new Error('source bytes changed');
  const read = (name: string) => execFileSync('tar', ['-xzOf', '-', './' + name], { input: archive, encoding: 'utf8' });
  const listing = execFileSync('tar', ['-tzf', '-'], { input: archive, encoding: 'utf8' });
  const topLevelFiles = listing
    .split('\n')
    .map((name) => name.replace(/^\.\//, ''))
    .filter((name) => name && !name.includes('/'));
  const detected = detectServerRuntime({ packageJson: read('package.json'), topLevelFiles });
  if ('error' in detected) throw new Error(detected.error);
  const declared = JSON.parse(read('.ecode/deploy.json'));
  const lock = parseEcodeLock(read(ECODE_LOCK_FILENAME));
  assertLockPublishable(lock);
  return {
    packageStart: detected.startCommand,
    start: declared.run,
    build: declared.build,
    generation: lock.storeGeneration,
    rev: lock.nixpkgsRev,
    payload: read('app.js'),
  };
}

it('derives all three plan inputs from the checked archive when the workspace has advanced', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'plan-inputs-'));
  try {
    mkdirSync(join(cwd, '.ecode'));
    function capture(version: 'B' | 'C') {
      const write = (name: string, bytes: string) => writeFileSync(join(cwd, name), bytes);
      write('package.json', JSON.stringify({ scripts: { start: 'node package-' + version + '.js' } }));
      write(
        '.ecode/deploy.json',
        JSON.stringify({ run: 'node declared-' + version + '.js', build: 'build-' + version }),
      );
      write(
        ECODE_LOCK_FILENAME,
        JSON.stringify({
          lockVersion: 1,
          storeGeneration: version === 'B' ? 'gen-2' : 'gen-3',
          nixpkgsRev: version.toLowerCase().repeat(40),
          bundles: [{ name: 'nodejs22', storePath: '/nix/store/fixture-node', sha256: 'd'.repeat(64) }],
        }),
      );
      write('app.js', version);
      return execFileSync('tar', ['-czf', '-', '.'], { cwd });
    }
    const b = capture('B');
    const c = capture('C');
    expect(fixturePlan(b, digest(b))).toEqual({
      packageStart: 'node package-B.js',
      start: 'node declared-B.js',
      build: 'build-B',
      generation: 'gen-2',
      rev: 'b'.repeat(40),
      payload: 'B',
    });
    expect(() => fixturePlan(c, digest(b))).toThrow('source bytes changed');
    expect(fixturePlan(c, digest(c))).toMatchObject({ generation: 'gen-3', build: 'build-C', payload: 'C' });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
