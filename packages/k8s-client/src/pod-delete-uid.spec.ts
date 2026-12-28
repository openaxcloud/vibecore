import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { KubectlWorkspaceK8sClient } from './index';

it('sends UID preconditions in every DELETE and propagates unrelated API errors', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pod-delete-'));
  const binary = join(dir, 'kubectl');
  const calls = join(dir, 'calls');

  try {
    await writeFile(
      binary,
      `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
if (!args.includes('--raw') || args[args.indexOf('--raw') + 1] !== '/api/v1/namespaces/workspaces/pods/ws-one') process.exit(2);
const body = JSON.parse(fs.readFileSync(args[args.indexOf('-f') + 1]));
const uid = body.preconditions.uid;
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(body) + '\\n');
if (uid !== 'original') { console.error('Error from server (' + uid + ')'); process.exit(1); }
`,
      { mode: 0o700 },
    );

    const client = new KubectlWorkspaceK8sClient(binary);
    const remove = (uid: string) => client.deletePodByUid('workspaces', 'ws-one', uid);
    await expect(remove('original')).resolves.toBe('accepted');
    await expect(remove('Conflict')).resolves.toBe('conflict');
    await expect(remove('NotFound')).resolves.toBe('absent');
    await expect(remove('Forbidden')).rejects.toThrow();
    await expect(remove('')).rejects.toThrow();

    const bodies = (await readFile(calls, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(bodies).toEqual(
      ['original', 'Conflict', 'NotFound', 'Forbidden'].map((uid) => ({
        apiVersion: 'v1',
        kind: 'DeleteOptions',
        preconditions: { uid },
      })),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
