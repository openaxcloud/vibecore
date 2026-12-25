import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

type CloudBuildStep = {
  id: string;
  waitFor?: string[];
  entrypoint?: string;
  args?: string[];
  allowFailure?: boolean;
  allowExitCodes?: number[];
};

type CloudBuildConfig = {
  steps: CloudBuildStep[];
};

const runtimeTier = parse(readFileSync('infra/cloudbuild/runtime-tier.yaml', 'utf8')) as CloudBuildConfig;

describe('runtime-tier Cloud Build resource safety', () => {
  it('serializes memory-heavy service image builds on the 8 GB worker', () => {
    const buildChain = [
      ['build-api', 'build-deps'],
      ['verify-api-migrations', 'build-api'],
      ['build-workspace-manager', 'verify-api-migrations'],
      ['build-preview-proxy', 'build-workspace-manager'],
      ['build-ai-gateway', 'build-preview-proxy'],
      ['build-worker', 'build-ai-gateway'],
      ['build-screenshotter', 'build-worker'],
      ['push-images', 'build-screenshotter'],
    ] as const;

    for (const [stepId, predecessorId] of buildChain) {
      const step = runtimeTier.steps.find(({ id }) => id === stepId);

      expect(step, `${stepId} must remain in runtime-tier.yaml`).toBeDefined();
      expect(step?.waitFor, `${stepId} must wait only for ${predecessorId}`).toEqual([predecessorId]);
    }
  });

  it('requires a blocking migration guard on the API image before continuing', () => {
    const guard = runtimeTier.steps.find(({ id }) => id === 'verify-api-migrations');

    expect(guard?.entrypoint).toBe('bash');
    expect(guard?.args).toEqual([
      'scripts/verify-api-migrations.sh',
      '${_REGION}-docker.pkg.dev/${_PROJECT}/${_REPO}/api:${_SHORT_SHA}',
    ]);
    expect(guard?.allowFailure ?? false).toBe(false);
    expect(guard?.allowExitCodes ?? []).toEqual([]);
  });

  it('primes the cache for every service image in the serialized chain', () => {
    const cacheScript = runtimeTier.steps.find(({ id }) => id === 'prime-cache')?.args?.join('\n') ?? '';

    for (const image of ['api', 'workspace-manager', 'preview-proxy', 'ai-gateway', 'worker', 'screenshotter']) {
      expect(cacheScript, `prime-cache must pull ${image}:latest`).toContain(image);
    }
  });
});
