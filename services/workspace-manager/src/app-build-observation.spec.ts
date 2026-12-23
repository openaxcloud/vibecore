import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appBuildPod, type K8sObject } from '@vibecore/k8s-client';
import { expect, it } from 'vitest';
import { createObservedBuildAttempt, observedBuildPod, readObservedBuild } from './app-build-observation.js';

const input = {
  namespace: 'workspaces',
  deploymentId: 'dep1',
  projectId: 'proj1',
  image: 'toolchain:local',
  revisionUrl: 'https://storage.googleapis.com/test-bucket/revisions/server-deploy/dep1.tgz',
  revisionSha256: 'b'.repeat(64),
  artifactUrl: 'unused',
  artifactHeaders: {},
  timeoutSeconds: 60,
};
const attempt = {
  buildId: 'build1',
  attemptId: 'attempt1',
  bucket: 'test-bucket',
  verifierImage: 'fixture/platform@sha256:' + 'a'.repeat(64),
};

function evidence() {
  const created = observedBuildPod(input, attempt);
  created.metadata.uid = 'pod1';

  const current = structuredClone(created);
  current.status = {
    initContainerStatuses: [
      { name: 'verify-source', state: { terminated: { exitCode: 0, message: input.revisionSha256 } } },
    ],
  };

  return { created, current };
}
it('keeps the default fetch and assigns verification exclusively to the platform init in the recipe', () => {
  const normal = appBuildPod(input);
  expect(normal.spec?.initContainers).toBeUndefined();
  expect(JSON.stringify(normal.spec?.containers)).toContain('REVISION_URL');

  const pod = observedBuildPod(
    { ...input, nixStorePvcName: 'fixture-pvc', nixStoreGenerationHash: 'sha256:' + 'a'.repeat(64) },
    attempt,
  );

  const inits = pod.spec!.initContainers as Array<Record<string, unknown>>;
  expect(inits).toHaveLength(2);
  expect(inits[1]).toMatchObject({
    name: 'verify-source',
    image: attempt.verifierImage,
    terminationMessagePolicy: 'File',
    volumeMounts: [{ name: 'work', mountPath: '/work' }],
    securityContext: { allowPrivilegeEscalation: false, capabilities: { drop: ['ALL'] } },
  });
  expect(pod.spec!.automountServiceAccountToken).toBe(false);
  expect(JSON.stringify(pod.spec!.containers)).not.toMatch(/REVISION_URL|tar xzf|termination-log/);
});
it('measures staging bytes before extraction and emits only the measured digest after success', () => {
  const root = mkdtempSync(join(tmpdir(), 'observed-tar-'));

  try {
    for (const label of ['B', 'C']) {
      const d = join(root, label);
      mkdirSync(d);
      writeFileSync(join(d, 'file'), label);
      execFileSync('tar', ['czf', join(root, label + '.tgz'), '-C', d, 'file']);
    }

    const digest = createHash('sha256')
      .update(readFileSync(join(root, 'B.tgz')))
      .digest('hex');

    const pod = observedBuildPod({ ...input, revisionSha256: digest }, attempt);
    const [init] = pod.spec!.initContainers as Array<{ command: string[] }>;

    // Replace only transport and the kubelet-owned output file with temporary files.
    const script = init.command[2]
      .replace('curl -fsS -o revision.tgz "$REVISION_URL"', 'cp "$FIXTURE" revision.tgz')
      .replace('/dev/termination-log', '"$RECEIPT"');

    for (const label of ['B', 'C']) {
      const cwd = join(root, 'attempt' + label),
        receipt = join(root, 'receipt' + label);
      mkdirSync(cwd);

      const result = spawnSync('sh', ['-c', script], {
        cwd,
        env: { PATH: '/usr/bin:/bin', FIXTURE: join(root, label + '.tgz'), REVISION_SHA256: digest, RECEIPT: receipt },
      });
      expect(result.status).toBe(label === 'B' ? 0 : 1);

      if (label === 'B') {
        expect(readFileSync(receipt, 'utf8')).toBe(digest);
        expect(readFileSync(join(cwd, 'app/file'), 'utf8')).toBe('B');
      } else {
        expect(existsSync(receipt)).toBe(false);
        expect(existsSync(join(cwd, 'app'))).toBe(false);
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
it('correlates the named init termination with the created UID and the exact build attempt', () => {
  const { created, current } = evidence();
  expect(readObservedBuild(input, attempt, created, current)).toEqual({
    buildId: 'build1',
    attemptId: 'attempt1',
    deploymentId: 'dep1',
    projectId: 'proj1',
    bucket: 'test-bucket',
    object: 'revisions/server-deploy/dep1.tgz',
    podUid: 'pod1',
    observedSha256: input.revisionSha256,
  });

  for (const changed of [
    { ...attempt, buildId: 'other' },
    { ...attempt, attemptId: 'other' },
    { ...attempt, verifierImage: attempt.verifierImage.replaceAll('a'.repeat(64), 'c'.repeat(64)) },
  ]) {
    expect(() => readObservedBuild(input, changed, created, current)).toThrow();
  }
  expect(() =>
    readObservedBuild({ ...input, revisionUrl: input.revisionUrl + '-other' }, attempt, created, current),
  ).toThrow();

  const wrongUid = structuredClone(current);
  wrongUid.metadata.uid = 'pod2';
  expect(() => readObservedBuild(input, attempt, created, wrongUid)).toThrow();

  for (const status of [
    {},
    { containerStatuses: current.status!.initContainerStatuses },
    ...[{ exitCode: 1, message: input.revisionSha256 }, { exitCode: 0, message: 'c'.repeat(64) }, { exitCode: 0 }].map(
      (terminated) => ({ initContainerStatuses: [{ name: 'verify-source', state: { terminated } }] }),
    ),
  ]) {
    expect(() => readObservedBuild(input, attempt, created, { ...current, status } as K8sObject)).toThrow();
  }
});

it('uses the UID from atomic creation and rejects a replacement at the same name', async () => {
  const { created, current } = evidence();

  let pod = current;

  const getPod = async () => pod;
  await expect(createObservedBuildAttempt({ getPod }, input, attempt)).rejects.toThrow(
    'BUILD_OBSERVATION_CREATE_REQUIRED',
  );

  const reader = await createObservedBuildAttempt({ createResource: async () => created, getPod }, input, attempt);
  expect((await reader.readReceipt()).podUid).toBe(created.metadata.uid);
  pod = { ...current, metadata: { ...current.metadata, uid: 'replacement' } };
  await expect(reader.readReceipt()).rejects.toThrow('BUILD_OBSERVATION_POD_MISMATCH');
});

it('attaches a verified init observation only to the same saved context on creation and observation', async () => {
  const ctx = savedContext();
  const { current } = evidence();

  const k8s = {
    createResource: async (manifest: K8sObject) => {
      current.spec = structuredClone(manifest.spec);
      current.metadata.annotations = { ...manifest.metadata.annotations };

      return { ...manifest, metadata: { ...manifest.metadata, uid: current.metadata.uid } };
    },
    getPod: async () => current,
  };

  for (const bad of [
    { ...ctx, buildId: 'other' },
    { ...ctx, tarSha256: '0'.repeat(64) },
    { ...ctx, workspaceId: 'other' },
  ]) {
    await expect(createObservedBuildAttempt(k8s, input, attempt, bad)).rejects.toThrow(
      'BUILD_OBSERVATION_BINDING_INVALID',
    );
  }
  await expect(createObservedBuildAttempt(k8s, { ...input, buildCommand: './run' }, attempt, ctx)).rejects.toThrow(
    'BUILD_OBSERVATION_BINDING_INVALID',
  );

  const reader = await createObservedBuildAttempt(k8s, input, attempt, ctx);
  expect(await reader.readReceipt()).toMatchObject({
    savedContext: ctx,
    podUid: 'pod1',
    observedSha256: ctx.tarSha256,
  });
  current.metadata.annotations!['vibecore.ai/saved-build-context'] = JSON.stringify({
    ...ctx,
    zipSha256: 'f'.repeat(64),
  });
  await expect(reader.readReceipt()).rejects.toThrow('BUILD_OBSERVATION_BINDING_INVALID');
});

function savedContext() {
  return {
    purpose: 'byte-inspection-only' as const,
    projectId: input.projectId,
    workspaceId: 'ws1',
    version: 2,
    buildId: attempt.buildId,
    deploymentId: input.deploymentId,
    generationKey: 'saved-workspace-generation/proj1/ws1/2',
    zipSha256: 'c'.repeat(64),
    object: 'revisions/server-deploy/dep1.tgz',
    tarSha256: input.revisionSha256,
    tarByteLength: 100,
  };
}

it('ends byte inspection without a build, artifact destination or transfer command', async () => {
  const source = {
    ...input,
    artifactUrl: 'fixture-upload-destination',
    artifactHeaders: { 'x-test': 'fixture-header' },
  };

  const legacy = appBuildPod(source);
  expect(JSON.stringify(legacy.spec!.containers)).toContain('ARTIFACT_PUT_URL');
  expect(JSON.stringify(legacy.spec!.containers)).toContain('--upload-file');

  let captured: K8sObject | undefined;
  await createObservedBuildAttempt(
    {
      createResource: async (manifest) => {
        captured = manifest;
        return { ...manifest, metadata: { ...manifest.metadata, uid: 'pod1' } };
      },
      getPod: async () => undefined,
    },
    source,
    attempt,
    savedContext(),
  );
  expect(captured).toBeDefined();

  const spec = captured!.spec!;
  expect(spec.containers).toMatchObject([{ image: attempt.verifierImage, command: ['sh', '-c', 'exit 0'], env: [] }]);
  expect(spec.initContainers).toHaveLength(1);
  expect(JSON.stringify(spec)).not.toMatch(
    /ARTIFACT_PUT_URL|ECODE_BUILD_COMMAND|fixture-upload-destination|fixture-header|context\.tgz|curl|--upload-file|REVISION_URL/,
  );
  expect(JSON.stringify(spec.initContainers)).toContain('sha256sum revision.tgz');

  const [verifier] = spec.initContainers as Array<{ command: string[] }>;
  const cwd = mkdtempSync(join(tmpdir(), 'inspection-offline-'));

  try {
    const shell = verifier.command[2].replace('/dev/termination-log', 'receipt');
    const bytes = Buffer.from('fixture source');
    const digest = createHash('sha256').update(bytes).digest('hex');

    const inspect = () =>
      spawnSync('sh', ['-c', shell], { cwd, env: { PATH: '/usr/bin:/bin', REVISION_SHA256: digest } });
    expect(inspect().status).not.toBe(0);
    expect(existsSync(join(cwd, 'receipt'))).toBe(false);
    writeFileSync(join(cwd, 'revision.tgz'), bytes);
    expect(inspect().status).toBe(0);
    expect(readFileSync(join(cwd, 'receipt'), 'utf8')).toBe(digest);
    expect(existsSync(join(cwd, 'context.tgz'))).toBe(false);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
  expect(appBuildPod(source)).toEqual(legacy);
});

it('sends and returns only the documented saved context fields', async () => {
  const expected = savedContext();
  const supplied = { ...expected, fixtureNote: 'private-fixture-marker' };
  const { current } = evidence();

  const reader = await createObservedBuildAttempt(
    {
      createResource: async (manifest) => {
        expect(JSON.parse(manifest.metadata.annotations!['vibecore.ai/saved-build-context'])).toEqual(expected);
        expect(JSON.stringify(manifest)).not.toContain(supplied.fixtureNote);
        current.spec = manifest.spec;
        current.metadata.annotations = manifest.metadata.annotations;

        return { ...manifest, metadata: { ...manifest.metadata, uid: current.metadata.uid } };
      },
      getPod: async () => current,
    },
    input,
    attempt,
    supplied,
  );

  const receipt = await reader.readReceipt();
  expect('savedContext' in receipt && receipt.savedContext).toEqual(expected);
});
