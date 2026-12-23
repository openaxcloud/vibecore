// Offline recipe only. The manager supplies the verifier image and attempt identity from trusted configuration.
import { isDeepStrictEqual } from 'node:util';
import {
  appBuildPod,
  appBuildScript,
  type AppBuildInput,
  type K8sObject,
  type WorkspaceK8sClient,
} from '@vibecore/k8s-client';
import { z } from 'zod';

type ObservationCode =
  | 'BUILD_OBSERVATION_BINDING_INVALID'
  | 'BUILD_OBSERVATION_CREATE_REQUIRED'
  | 'BUILD_OBSERVATION_DIGEST_MISMATCH'
  | 'BUILD_OBSERVATION_MISSING'
  | 'BUILD_OBSERVATION_OBJECT_MISMATCH'
  | 'BUILD_OBSERVATION_POD_MISMATCH'
  | 'BUILD_OBSERVATION_VERIFIER_MISMATCH';

class BuildObservationError extends Error {
  constructor(readonly code: ObservationCode) {
    super(code);
  }
}

type Attempt = { buildId: string; attemptId: string; verifierImage: string; bucket: string };

const verifier = 'verify-source';

function identity(input: AppBuildInput, attempt: Attempt) {
  const id = /^[a-zA-Z0-9_-]{1,63}$/;

  if (
    ![input.deploymentId, input.projectId, attempt.attemptId, attempt.buildId].every((v) => v && id.test(v)) ||
    !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(attempt.bucket) ||
    !/^[^\s@]+@sha256:[a-f0-9]{64}$/.test(attempt.verifierImage) ||
    !/^[a-f0-9]{64}$/.test(input.revisionSha256 ?? '')
  ) {
    throw new BuildObservationError('BUILD_OBSERVATION_BINDING_INVALID');
  }

  const object = 'revisions/server-deploy/' + input.deploymentId + '.tgz';
  const url = new URL(input.revisionUrl);

  if (
    url.origin !== 'https://storage.googleapis.com' ||
    url.username ||
    url.password ||
    url.hash ||
    url.pathname !== '/' + attempt.bucket + '/' + object
  ) {
    throw new BuildObservationError('BUILD_OBSERVATION_OBJECT_MISMATCH');
  }

  return {
    buildId: attempt.buildId,
    attemptId: attempt.attemptId,
    projectId: input.projectId!,
    deploymentId: input.deploymentId,
    bucket: attempt.bucket,
    object,
  };
}

export function observedBuildPod(input: AppBuildInput, attempt: Attempt, inspectionOnly = false) {
  const binding = identity(input, attempt);
  const pod = appBuildPod(input);
  const spec = pod.spec!;

  const [app] = spec.containers as Array<{
    env: Array<{ name: string; value: string }>;
    image: string;
    command: string[];
    securityContext: object;
    resources: object;
  }>;

  if (inspectionOnly) {
    app.image = attempt.verifierImage;
    app.command = ['sh', '-c', 'exit 0'];
    app.env = [];
  } else {
    app.command = ['sh', '-lc', appBuildScript(input.artifactHeaders, true)];
    app.env = app.env.filter((e) => e.name !== 'REVISION_URL' && e.name !== 'REVISION_SHA256');
  }

  pod.metadata.annotations = { 'vibecore.ai/build-source': JSON.stringify(binding) };
  spec.initContainers = [
    ...(inspectionOnly ? [] : ((spec.initContainers as unknown[] | undefined) ?? [])),
    {
      name: verifier,
      image: attempt.verifierImage,
      workingDir: '/work',
      command: [
        'sh',
        '-c',
        [
          'set -eu',
          ...(inspectionOnly ? [] : ['curl -fsS -o revision.tgz "$REVISION_URL"']),
          'sum=$(sha256sum revision.tgz)',
          'measured=${sum%% *}',
          'test "$measured" = "$REVISION_SHA256"',
          ...(inspectionOnly ? [] : ['mkdir app', 'tar xzf revision.tgz -C app', 'rm revision.tgz']),
          'printf %s "$measured" > /dev/termination-log',
        ].join('\n'),
      ],
      terminationMessagePath: '/dev/termination-log',
      terminationMessagePolicy: 'File',
      env: [
        ...(inspectionOnly ? [] : [{ name: 'REVISION_URL', value: input.revisionUrl }]),
        { name: 'REVISION_SHA256', value: input.revisionSha256 },
      ],
      volumeMounts: [{ name: 'work', mountPath: '/work' }],
      resources: app.resources,
      securityContext: app.securityContext,
    },
  ];

  return pod;
}

// created MUST be the API server response from createResource, never apply() or a lookup by name.
export function readObservedBuild(
  input: AppBuildInput,
  attempt: Attempt,
  created: K8sObject,
  current: K8sObject,
  inspectionOnly = false,
) {
  const binding = identity(input, attempt);
  const uid = created.metadata.uid;
  const name = appBuildPod(input).metadata.name;

  if (
    !uid ||
    current.metadata.uid !== uid ||
    [created, current].some(
      (p) =>
        p.kind !== 'Pod' ||
        p.metadata.name !== name ||
        p.metadata.namespace !== input.namespace ||
        p.metadata.annotations?.['vibecore.ai/build-source'] !== JSON.stringify(binding),
    )
  ) {
    throw new BuildObservationError('BUILD_OBSERVATION_POD_MISMATCH');
  }

  const intended = (
    observedBuildPod(input, attempt, inspectionOnly).spec!.initContainers as Array<Record<string, unknown>>
  ).at(-1)!;

  for (const p of [created, current]) {
    const inits = z.array(z.record(z.unknown())).parse(p.spec?.initContainers);

    if (inspectionOnly) {
      const containers = z.array(z.record(z.unknown())).parse(p.spec?.containers);
      const [main] = containers;

      if (
        inits.length !== 1 ||
        containers.length !== 1 ||
        main.image !== attempt.verifierImage ||
        !isDeepStrictEqual(main.command, ['sh', '-c', 'exit 0']) ||
        !isDeepStrictEqual(main.env ?? [], []) ||
        main.lifecycle ||
        main.envFrom ||
        main.args ||
        main.livenessProbe ||
        main.readinessProbe ||
        main.startupProbe
      ) {
        throw new BuildObservationError('BUILD_OBSERVATION_VERIFIER_MISMATCH');
      }
    }

    const matches = inits.filter((i) => i.name === verifier);
    const actual = matches[0];

    if (
      matches.length !== 1 ||
      !actual ||
      ![
        'image',
        'command',
        'env',
        'workingDir',
        'terminationMessagePath',
        'terminationMessagePolicy',
        'volumeMounts',
      ].every((key) => isDeepStrictEqual(actual[key], intended[key]))
    ) {
      throw new BuildObservationError('BUILD_OBSERVATION_VERIFIER_MISMATCH');
    }
  }

  const statuses = z
    .array(z.object({ name: z.string(), state: z.unknown() }))
    .parse(current.status?.initContainerStatuses);

  const matches = statuses.filter((i) => i.name === verifier);

  if (matches.length !== 1) {
    throw new BuildObservationError('BUILD_OBSERVATION_MISSING');
  }

  const { terminated } = z
    .object({ terminated: z.object({ exitCode: z.literal(0), message: z.string().regex(/^[0-9a-f]{64}$/) }) })
    .parse(matches[0].state);

  if (terminated.message !== input.revisionSha256) {
    throw new BuildObservationError('BUILD_OBSERVATION_DIGEST_MISMATCH');
  }

  return { ...binding, podUid: uid, observedSha256: terminated.message };
}

// Only these scalar fields may leave the manager in pod annotations and receipts.
const savedContextSchema = z
  .object({
    purpose: z.literal('byte-inspection-only'),
    projectId: z.string().min(1),
    workspaceId: z.string().min(1),
    version: z.number().int().safe().positive(),
    buildId: z.string().min(1),
    deploymentId: z.string().min(1),
    generationKey: z.string().min(1),
    zipSha256: z.string().regex(/^[a-f0-9]{64}$/),
    object: z.string().min(1),
    tarSha256: z.string().regex(/^[a-f0-9]{64}$/),
    tarByteLength: z.number().int().safe().positive(),
  })
  .strip();

type SavedContext = Readonly<z.infer<typeof savedContextSchema>>;

// Recipe-only entry. The caller owns waiting and cleanup. Create conflict is terminal for this attempt.
export async function createObservedBuildAttempt(
  k8s: Pick<WorkspaceK8sClient, 'createResource' | 'getPod'>,
  input: AppBuildInput,
  attempt: Attempt,
  savedContext?: SavedContext,
) {
  const source = structuredClone(input);
  const expected = structuredClone(attempt);

  if (!k8s.createResource) {
    throw new BuildObservationError('BUILD_OBSERVATION_CREATE_REQUIRED');
  }

  const manifest = observedBuildPod(source, expected, Boolean(savedContext));
  const context = savedContext && Object.freeze(savedContextSchema.parse(savedContext));

  if (context) {
    const b = identity(source, expected);

    if (
      context.purpose !== 'byte-inspection-only' ||
      Boolean(source.buildCommand) ||
      context.projectId !== b.projectId ||
      context.deploymentId !== b.deploymentId ||
      context.buildId !== b.buildId ||
      context.object !== b.object ||
      context.tarSha256 !== source.revisionSha256 ||
      !context.workspaceId ||
      !Number.isSafeInteger(context.version) ||
      context.version < 1 ||
      !Number.isSafeInteger(context.tarByteLength) ||
      context.tarByteLength < 1 ||
      !/^[a-f0-9]{64}$/.test(context.zipSha256) ||
      context.generationKey !==
        [
          'saved-workspace-generation',
          encodeURIComponent(b.projectId),
          encodeURIComponent(context.workspaceId),
          context.version,
        ].join('/')
    ) {
      throw new BuildObservationError('BUILD_OBSERVATION_BINDING_INVALID');
    }

    manifest.metadata.annotations!['vibecore.ai/saved-build-context'] = JSON.stringify(context);
  }

  const created = await k8s.createResource(manifest);

  if (!created.metadata.uid) {
    throw new BuildObservationError('BUILD_OBSERVATION_POD_MISMATCH');
  }

  return {
    podUid: created.metadata.uid,
    readReceipt: async () => {
      const current = await k8s.getPod(source.namespace, appBuildPod(source).metadata.name);

      if (!current) {
        throw new BuildObservationError('BUILD_OBSERVATION_MISSING');
      }

      const receipt = readObservedBuild(source, expected, created, current, Boolean(context));

      if (!context) {
        return receipt;
      }

      if (
        [created, current].some(
          (p) => p.metadata.annotations?.['vibecore.ai/saved-build-context'] !== JSON.stringify(context),
        )
      ) {
        throw new BuildObservationError('BUILD_OBSERVATION_BINDING_INVALID');
      }

      return { ...receipt, savedContext: context };
    },
  };
}
