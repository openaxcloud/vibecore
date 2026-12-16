import assert from 'node:assert/strict';
import { constants as flags } from 'node:fs';
import { open, realpath, rename } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';

export function permitsFailureMarker(env: NodeJS.ProcessEnv) {
  return (
    env.VC_FAILURE_DIAGNOSTIC === '1' &&
    env.GITHUB_ACTIONS === 'true' &&
    env.RUNNER_ENVIRONMENT === 'github-hosted' &&
    env.RUNNER_OS === 'Linux' &&
    env.GITHUB_EVENT_NAME === 'schedule' &&
    env.GITHUB_REF === 'refs/heads/main' &&
    env.GITHUB_WORKFLOW_REF === 'openaxcloud/vibecore/.github/workflows/e2e-runtime.yml@refs/heads/main'
  );
}

export type FailureScenario = 'preview' | 'terminal' | 'static-running';

// Preserve the existing preview filenames and isolate the terminal attempt namespace.
export function attemptSuffix(scenario: FailureScenario, retry: number) {
  assert(
    (scenario === 'preview' || scenario === 'terminal' || scenario === 'static-running') && [0, 1, 2].includes(retry),
  );
  return (scenario === 'preview' ? '' : scenario + '-') + retry;
}

async function withDir<T>(
  root: string,
  dir: string,
  retry: number,
  scenario: FailureScenario,
  fn: (marker: string) => Promise<T>,
) {
  assert([0, 1, 2].includes(retry) && resolve(dir) === dir && resolve(root) === root);

  const parent = dirname(dir);
  assert(
    dirname(parent) === root &&
      /^vc-private-[a-zA-Z0-9]{6}$/.test(basename(parent)) &&
      /^failure-[a-zA-Z0-9]{6}$/.test(basename(dir)) &&
      (await realpath(root)) === root,
  );

  const openDir = (path: string) => open(path, flags.O_RDONLY | flags.O_DIRECTORY | flags.O_NOFOLLOW);
  const owner = await openDir(parent);

  try {
    const secured = async (handle: typeof owner) => {
      const s = await handle.stat();
      assert(s.uid === process.getuid?.() && !(s.mode & 0o077));
    };
    await secured(owner);

    const child = await openDir(join('/proc/self/fd', String(owner.fd), basename(dir)));

    try {
      await secured(child);
      return await fn(join('/proc/self/fd', String(child.fd), 'failure-' + attemptSuffix(scenario, retry)));
    } finally {
      await child.close();
    }
  } finally {
    await owner.close();
  }
}

export async function readMarker(root: string, dir: string, retry: number, scenario: FailureScenario = 'preview') {
  return withDir(root, dir, retry, scenario, async (path) => {
    const file = await open(path, flags.O_RDONLY | flags.O_NOFOLLOW | flags.O_NONBLOCK);

    try {
      const stat = await file.stat();
      assert(
        stat.isFile() &&
          stat.nlink === 1 &&
          stat.uid === process.getuid?.() &&
          !(stat.mode & 0o077) &&
          stat.size <= 256,
      );

      const buffer = Buffer.alloc(257);
      const { bytesRead } = await file.read(buffer);
      assert(bytesRead <= 256 && bytesRead === stat.size);

      return JSON.parse(buffer.toString('utf8', 0, bytesRead));
    } finally {
      await file.close();
    }
  });
}

export async function writeMarker(
  root: string,
  dir: string,
  retry: number,
  at: number,
  tag: string,
  scenario: FailureScenario = 'preview',
  projectTag?: string,
) {
  assert(projectTag === undefined || /^[a-f0-9]{64}$/.test(projectTag));
  assert(Number.isSafeInteger(at) && /^[a-f0-9]{64}$/.test(tag));

  return withDir(root, dir, retry, scenario, async (path) => {
    const file = await open(path + '.tmp', 'wx', 0o600);

    try {
      await file.writeFile(JSON.stringify({ at, tag, projectTag }));
    } finally {
      await file.close();
    }
    await rename(path + '.tmp', path);
  });
}
