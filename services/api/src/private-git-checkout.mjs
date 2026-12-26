import fs from 'node:fs';
import { mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import git from 'isomorphic-git';

const invalid = (code, status = 502) => Object.assign(new Error(), { code, status });

/*
 * Called only on the broker's newly cloned, private, depth-one repo.
 * Return the reachable tip/tree/blobs, never local config or credentials.
 */
export async function exportTip(dir, oid) {
  const pending = [oid],
    seen = new Set(),
    objects = [];

  let size = 0;

  while (pending.length) {
    const next = pending.pop();

    if (seen.has(next)) {
      continue;
    }

    seen.add(next);

    if (seen.size > 10000) {
      throw invalid('GIT_TRANSFER_LIMIT', 413);
    }

    const { object: bytes, type } = await git.readObject({ fs, dir, oid: next, format: 'content' });
    size += bytes.length;

    if (size > 32 * 1024 * 1024) {
      throw invalid('GIT_TRANSFER_LIMIT', 413);
    }

    objects.push({ oid: next, type, bytes });

    if (type === 'commit') {
      if (next !== oid) {
        throw invalid('UNEXPECTED_COMMIT');
      }

      pending.push((await git.readCommit({ fs, dir, oid: next })).commit.tree);
    } else if (type === 'tree') {
      for (const entry of (await git.readTree({ fs, dir, oid: next })).tree) {
        if (entry.type !== 'commit') {
          pending.push(entry.oid);
        }
      }
    } else if (type !== 'blob') {
      throw invalid('UNEXPECTED_OBJECT_TYPE');
    }
  }

  return { oid, objects };
}

/*
 * Destination comes only from the trusted project allocator. Refuse existing dirs.
 * Materialize only admitted regular files. Never checkout hooks, links or gitlinks.
 */
export async function receiveTip(dir, snapshot, branch, remote) {
  if (
    !/^[\w-]+(?:\/[\w-]+)*$/.test(branch) ||
    !/^https:\/\/github\.com\/[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+\.git$/.test(remote)
  ) {
    throw invalid('INVALID_GIT_DESTINATION');
  }

  await mkdir(dir, { mode: 0o700 });

  try {
    await git.init({ fs, dir, defaultBranch: branch });

    for (const { type, oid, bytes } of snapshot.objects) {
      if (
        !['tree', 'commit', 'blob'].includes(type) ||
        (await git.writeObject({ fs, dir, type, object: bytes, format: 'content' })) !== oid
      ) {
        throw invalid('INVALID_OBJECT');
      }
    }

    const { commit } = await git.readCommit({ fs, dir, oid: snapshot.oid });

    if (commit.parent.length) {
      await writeFile(join(dir, '.git', 'shallow'), snapshot.oid + '\n');
    }

    const files = [];

    let materializedBytes = 0,
      entries = 0;

    async function writeTree(tree, prefix) {
      for (const entry of (await git.readTree({ fs, dir, oid: tree })).tree) {
        if (++entries > 10000) {
          throw invalid('GIT_TRANSFER_LIMIT', 413);
        }

        const name = entry.path;

        if (!name || name === '.' || name === '..' || /[\\/\0]/.test(name)) {
          throw invalid('INVALID_TREE_ENTRY');
        }

        if (name.toLowerCase() === '.git' || (!prefix && name === '.vibecore-workspaces')) {
          continue;
        }

        const path = prefix ? prefix + '/' + name : name;

        if (entry.type === 'tree') {
          await mkdir(join(dir, path));
          await writeTree(entry.oid, path);
        } else if (entry.type === 'blob' && ['100644', '100755'].includes(entry.mode)) {
          const bytes = Buffer.from((await git.readBlob({ fs, dir, oid: entry.oid })).blob);
          materializedBytes += bytes.length;

          if (materializedBytes > 32 * 1024 * 1024) {
            throw invalid('GIT_TRANSFER_LIMIT', 413);
          }

          await writeFile(join(dir, path), bytes, { flag: 'wx', mode: entry.mode === '100755' ? 0o755 : 0o644 });
          await git.add({ fs, dir, filepath: path });
          files.push({ path, bytes });
        }
      }
    }
    await writeTree(commit.tree, '');
    await git.addRemote({ fs, dir, remote: 'origin', url: remote });
    await git.writeRef({ fs, dir, ref: 'refs/heads/' + branch, value: snapshot.oid });
    await git.writeRef({ fs, dir, ref: 'refs/remotes/origin/' + branch, value: snapshot.oid });
    await git.setConfig({ fs, dir, path: 'branch.' + branch + '.remote', value: 'origin' });
    await git.setConfig({ fs, dir, path: 'branch.' + branch + '.merge', value: 'refs/heads/' + branch });

    return files;
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
}
