import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, mkdir, open, readFile, realpath } from 'node:fs/promises';
import { dirname, join, relative, isAbsolute, sep } from 'node:path';
import { z } from 'zod';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const identitySchema = z.object({
  projectId: z.string().min(1).max(256),
  workspaceId: z.string().min(1).max(256),
  incarnation: z.string().uuid(),
  revision: z.string().min(1).max(256),
  operation: z.string().uuid(),
  // Restrict this qualification to a single entry under a trusted mount root.
  path: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,159}$/),
  before: digest.nullable(),
  after: digest,
});
const requestSchema = identitySchema.extend({ content: z.string() }).strict();
type Identity = z.infer<typeof identitySchema>;

export interface MutationJournal {
  directory: string;
  projectId: string;
  incarnation: string;
  matchesManifest(identity: Identity): Promise<boolean>;
}

function unknown(): never {
  throw Object.assign(new Error('Mutation outcome unconfirmed'), { statusCode: 409, code: 'MUTATION_UNCONFIRMED' });
}

async function syncDir(path: string) {
  const fd = await open(path, constants.O_RDONLY | constants.O_DIRECTORY);
  try {
    await fd.sync();
  } finally {
    await fd.close();
  }
}

async function writeNew(path: string, data: Buffer | string) {
  const fd = await open(path, 'wx', 0o600);
  try {
    await fd.writeFile(data);
    await fd.sync();
  } finally {
    await fd.close();
  }
}

async function verifyFile(target: string, stage: string, expected: Buffer) {
  const fd = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await fd.stat({ bigint: true });
    const pinned = await lstat(stage, { bigint: true });
    if (
      !before.isFile() ||
      before.dev !== pinned.dev ||
      before.ino !== pinned.ino ||
      before.size !== BigInt(expected.length)
    )
      unknown();
    const bytes = Buffer.alloc(expected.length);
    let position = 0;
    while (position < bytes.length) {
      const { bytesRead } = await fd.read(bytes, position, bytes.length - position, position);
      if (!bytesRead) unknown();
      position += bytesRead;
    }
    const after = await lstat(target, { bigint: true });
    if (
      after.dev !== before.dev ||
      after.ino !== before.ino ||
      after.ctimeNs !== before.ctimeNs ||
      !bytes.equals(expected)
    )
      unknown();
  } finally {
    await fd.close();
  }
}

// The stage is retained as the inode witness even after an acknowledgement.
// Re-delivery is observation-only, including when no target is found.
export async function createObserved(
  config: MutationJournal,
  root: string,
  workspace: string | undefined,
  max: number,
  raw: unknown,
  readOnly = false,
) {
  const { content, ...identity } = requestSchema.parse(raw);
  const data = Buffer.from(content);
  if (
    workspace !== identity.workspaceId ||
    config.projectId !== identity.projectId ||
    config.incarnation !== identity.incarnation ||
    identity.before !== null ||
    data.length > max ||
    createHash('sha256').update(data).digest('hex') !== identity.after
  )
    unknown();
  try {
    const base = await realpath(root),
      journal = await realpath(config.directory);
    const rel = relative(base, journal),
      reverse = relative(journal, base);
    const outside = (p: string) => p === '..' || p.startsWith('..' + sep) || isAbsolute(p);
    const meta = await lstat(journal);
    if (
      !outside(rel) ||
      !outside(reverse) ||
      !meta.isDirectory() ||
      (meta.mode & 0o077) !== 0 ||
      typeof process.getuid !== 'function' ||
      meta.uid !== process.getuid() ||
      !(await config.matchesManifest(identity))
    )
      unknown();
    const op = join(journal, identity.operation),
      intent = join(op, 'intent'),
      stage = join(op, 'stage');
    const target = join(base, identity.path);
    const entry = JSON.stringify(identity);
    let fresh = !readOnly;
    try {
      if (!readOnly) await mkdir(op, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      fresh = false;
    }
    if (fresh) {
      await syncDir(journal);
      await writeNew(intent, entry);
      await writeNew(stage, data);
      await syncDir(op);
      if (!(await config.matchesManifest(identity))) unknown();
      // link(2) publishes all staged bytes, fails on EEXIST, and cannot replace a user's entry.
      await link(stage, target);
    } else if ((await readFile(intent, 'utf8')) !== entry) unknown();
    if (!readOnly) await syncDir(dirname(target));
    await verifyFile(target, stage, data);
    if (!(await config.matchesManifest(identity))) unknown();
    await verifyFile(target, stage, data);
    const observed = join(op, 'observed');
    if (readOnly) {
      if ((await readFile(observed, 'utf8')) !== identity.after) unknown();
      return {
        operation: identity.operation,
        revision: identity.revision,
        sha256: identity.after,
        state: 'observed' as const,
      };
    }
    try {
      await writeNew(observed, identity.after);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || (await readFile(observed, 'utf8')) !== identity.after)
        unknown();
      const fd = await open(observed, 'r');
      try {
        await fd.sync();
      } finally {
        await fd.close();
      }
    }
    await syncDir(op);
    if (!(await config.matchesManifest(identity))) unknown();
    await verifyFile(target, stage, data);
    return {
      operation: identity.operation,
      revision: identity.revision,
      sha256: identity.after,
      state: 'observed' as const,
    };
  } catch {
    return unknown();
  }
}
