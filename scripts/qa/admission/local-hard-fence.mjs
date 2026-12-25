/*
 * Single-use qualification endpoint in a supervisor-owned disposable directory.
 * The callback must await its durable write. It cannot attest other writers.
 */
import { lstat, open } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';

export async function startQualificationWriter(dir, write) {
  const stat = await lstat(dir);

  if (!stat.isDirectory() || stat.uid !== process.getuid() || stat.mode & 0o077) {
    throw Error('PRIVATE_DIRECTORY_REQUIRED');
  }

  /*
   * Claim the incarnation before listening. Crash at any later point requires
   * reconciliation; a restarted supervisor must never resurrect this endpoint.
   */
  let marker;

  try {
    marker = await open(join(dir, 'incarnation.used'), 'wx', 0o600);
  } catch (error) {
    if (error.code === 'EEXIST') {
      throw Error('FENCED_OR_PRIOR_INCARNATION');
    }

    throw error;
  }

  try {
    await marker.sync();
  } finally {
    await marker.close();
  }

  const parent = await open(dir, 'r');

  try {
    await parent.sync();
  } finally {
    await parent.close();
  }

  const pending = new Set();

  let closing = false,
    uncertain = false,
    completion;

  const server = createServer((req, res) => {
    if (closing || req.method !== 'POST' || req.url !== '/') {
      res.writeHead(503).end();
      return;
    }

    const effect = Promise.resolve().then(write);
    pending.add(effect);
    effect
      .then(
        () => res.writeHead(204).end(),
        () => {
          uncertain = true;
          res.writeHead(503).end();
        },
      )
      .finally(() => pending.delete(effect));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(join(dir, 'writer.sock'), resolve);
  });

  return {
    fence() {
      if (completion) {
        return completion;
      }

      closing = true;
      completion = (async () => {
        await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
        await Promise.allSettled([...pending]);

        if (uncertain) {
          throw Error('WRITE_OUTCOME_UNKNOWN');
        }
      })();

      return completion;
    },
  };
}
