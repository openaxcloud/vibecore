import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
// eslint-disable-next-line no-restricted-imports -- The API runs this module under NodeNext.
import { GitCliProvider, LocalProjectStorage } from '../project-storage.js';

it('preserves the shallow branch tip and clean origin so a normal push is a fast-forward', async () => {
  const root = await mkdtemp(join(tmpdir(), 'import-identity-'));
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const seed = join(root, 'seed');
  const bare = join(root, 'bare');
  const bin = join(root, 'bin');
  const project = join(root, 'storage', 'project');

  try {
    await mkdir(bin);
    git(root, 'init', '-q', '-b', 'topic', seed);
    await mkdir(join(seed, 'bin'));
    await writeFile(join(seed, 'bin', 'greeting'), '#!/bin/sh\necho hello\n', { mode: 0o755 });
    await writeFile(join(seed, 'proof'), 'before');
    await symlink('greeting', join(seed, 'bin', 'greeting-link'));
    git(seed, 'add', 'proof', 'bin');
    git(seed, '-c', 'user.name=Fixture', '-c', 'user.email=qa@example.invalid', 'commit', '-qm', 'initial');

    const tip = git(seed, 'rev-parse', 'HEAD');
    git(root, 'clone', '-q', '--bare', seed, bare);
    vi.stubEnv('FIXTURE_GIT', execFileSync('which', ['git'], { encoding: 'utf8' }).trim());
    vi.stubEnv('FIXTURE_BARE', bare);
    vi.stubEnv('PROJECT_STORAGE_DIR', join(root, 'storage'));
    vi.stubEnv('PATH', bin + ':' + process.env.PATH);

    // Substitute only the network clone. Every subsequent Git operation uses the real binary.
    await writeFile(
      join(bin, 'git'),
      `#!/bin/sh
set -eu
for arg in "$@"; do
  if [ "$arg" = clone ]; then
    for dest in "$@"; do :; done
    "$FIXTURE_GIT" clone --quiet --no-local --depth=1 --branch topic "$FIXTURE_BARE" "$dest"
    chmod 4755 "$dest/bin/greeting"
    chmod 755 "$dest/proof"
    "$FIXTURE_GIT" -C "$dest" config fixture.private local-only
    mkdir -p "$dest/.git/hooks"
    touch "$dest/.git/hooks/fixture-marker" "$dest/.git/objects/info/fixture-marker"
    exit 0
  fi
done
exec "$FIXTURE_GIT" "$@"
`,
      { mode: 0o755 },
    );

    const provider = new GitCliProvider({ resolveHost: async () => ['192.0.2.1'] });
    const remote = 'https://fixture.invalid/repo.git';

    const imported = await provider.importRepository({
      repositoryUrl: remote + '?fixture=private',
      projectId: 'project',
    });
    await new LocalProjectStorage().writeFiles('project', imported.files);
    expect(imported.defaultBranch).toBe('topic');
    expect(git(project, 'remote', 'get-url', 'origin')).toBe(remote);
    expect(git(project, 'rev-parse', '--is-shallow-repository')).toBe('true');
    expect(git(project, 'rev-parse', '@{upstream}')).toBe(tip);
    expect((await stat(join(project, 'bin', 'greeting'))).mode & 0o100).toBe(0o100);
    expect((await stat(join(project, 'bin', 'greeting'))).mode & 0o7000).toBe(0);
    expect((await stat(join(project, 'proof'))).mode & 0o111).toBe(0);
    expect(imported.files.map((file) => file.path)).not.toContain('bin/greeting-link');
    await expect(stat(join(project, 'bin', 'greeting-link'))).rejects.toMatchObject({ code: 'ENOENT' });

    // The existing import excludes symlinks even when tracked.
    expect(git(project, 'status', '--porcelain')).toBe('D bin/greeting-link');
    expect(await readFile(join(project, '.git/config'), 'utf8')).not.toMatch(
      /fixture\.private|local-only|fixture=private/,
    );
    await expect(readFile(join(project, '.git/objects/info/fixture-marker'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readFile(join(project, '.git/hooks/fixture-marker'))).rejects.toMatchObject({ code: 'ENOENT' });

    await writeFile(join(project, 'proof'), 'after\n');

    const commit = await provider.commit({
      projectId: 'project',
      message: 'change',
      files: [],
      selectedFiles: ['proof'],
    });
    expect(git(project, 'rev-parse', 'HEAD^')).toBe(tip);
    git(project, 'config', 'url.' + bare + '.insteadOf', remote);
    // Recreate the provider with the same storage, as when reopening this project.
    const reopened = new GitCliProvider();
    expect(await reopened.status('project')).toMatchObject({ branch: 'topic', detached: false, ahead: 1, behind: 0 });
    expect((await reopened.logGraph('project', 1))[0]).toMatchObject({ sha: commit.sha, parents: [tip] });

    await reopened.push({ projectId: 'project', branch: 'topic' });
    expect(await reopened.status('project')).toMatchObject({ branch: 'topic', ahead: 0, behind: 0 });
    execFileSync(process.env.FIXTURE_GIT!, ['clone', '--quiet', '--no-local', bare, 'readback'], { cwd: root });
    expect(git(join(root, 'readback'), 'rev-parse', 'HEAD')).toBe(commit.sha);
    expect(await readFile(join(root, 'readback/proof'), 'utf8')).toBe('after\n');
  } finally {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});
