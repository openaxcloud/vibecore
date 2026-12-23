import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { decodeFileContent } from './project-storage.js';
import { readGitGenerationModes, readWorkspaceGeneration, validatedGenerationFiles } from './saved-generation.js';
import { REVISION_EXCLUDES, serverDeployRevisionObjectKey } from './server-deploy-transfer.js';

type Generation = Parameters<typeof readWorkspaceGeneration>[1];
type Attempt = Pick<Generation, 'projectId' | 'workspaceId' | 'version'> & { deploymentId: string; buildId: string };

const tar = promisify(execFile);

class ContextScopeError extends Error {
  readonly code = 'SAVED_GENERATION_CONTEXT_SCOPE_MISMATCH';
  constructor() {
    super();
    this.message = this.code;
  }
}

// Recipe only. The caller supplies the authorized build identity; no workspace path is accepted.
export async function createSavedGenerationContext(
  db: Parameters<typeof readWorkspaceGeneration>[0],
  generation: Generation,
  attempt: Attempt,
  modePolicy?: 'verified-git',
) {
  const ref = { ...generation };
  const { projectId, workspaceId, version, deploymentId, buildId } = attempt;
  const scope = { projectId, workspaceId, version, deploymentId, buildId };

  if (
    scope.projectId !== ref.projectId ||
    scope.workspaceId !== ref.workspaceId ||
    scope.version !== ref.version ||
    ![scope.buildId, scope.deploymentId].every((id) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,63}$/.test(id))
  ) {
    throw new ContextScopeError();
  }

  const zip = await readWorkspaceGeneration(db, ref);
  const files = await validatedGenerationFiles(zip.toString('base64'));

  const modes =
    modePolicy === 'verified-git'
      ? await readGitGenerationModes(
          db,
          ref,
          files.map((f) => f.path),
        )
      : undefined;

  const dir = await mkdtemp(join(tmpdir(), 'generation-context-'));

  try {
    const source = join(dir, 'src');
    await mkdir(source);

    for (const file of files) {
      const path = join(source, file.path);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, decodeFileContent(file.content, file.encoding), { flag: 'wx', mode: 0o600 });

      if (modes?.get(file.path) === '100755') {
        await chmod(path, 0o700);
      }
    }

    const output = join(dir, 'context.tgz');

    // X preserves only the executable bit staged from the verified table.
    await tar(
      'tar',
      [
        '--sort=name',
        '--format=gnu',
        '--mtime=@0',
        '--owner=0',
        '--group=0',
        '--numeric-owner',
        '--mode=u=rwX,go=rX',
        ...REVISION_EXCLUDES.map((path) => '--exclude=' + path),
        '-czf',
        output,
        '-C',
        source,
        '.',
      ],
      { env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' } },
    );

    const bytes = await readFile(output);

    const binding = Object.freeze({
      ...scope,
      generationKey: ref.key,
      zipSha256: createHash('sha256').update(zip).digest('hex'),
      object: serverDeployRevisionObjectKey(scope.deploymentId),
      tarSha256: createHash('sha256').update(bytes).digest('hex'),
      tarByteLength: bytes.length,
    });

    return { binding, bytes };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
