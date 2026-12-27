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

  it('loads the API entry graph in the final non-root image and boots compiled services in CI', () => {
    const dockerfile = readFileSync('infra/docker/node-service.Dockerfile', 'utf8');
    const finalStage = dockerfile.slice(dockerfile.lastIndexOf('FROM '));
    const gate = finalStage.indexOf('node --experimental-vm-modules --import tsx ./check-api-entry.mjs');
    expect(finalStage.indexOf('COPY --from=build /runtime /runtime')).toBeGreaterThanOrEqual(0);
    expect(finalStage.indexOf('USER node')).toBeGreaterThan(finalStage.indexOf('COPY --from=build /runtime /runtime'));
    expect(gate).toBeGreaterThan(finalStage.indexOf('USER node'));
    expect(finalStage).toContain('RUN --network=none --mount=type=bind,source=scripts/qa/check-api-entry.mjs');
    expect(finalStage).toContain('if [ "${PACKAGE_FILTER}" = "@vibecore/api" ]; then node');

    const ci = parse(readFileSync('.github/workflows/ci.yml', 'utf8'));
    const steps = ci.jobs.ci.steps as { name: string; run?: string; 'continue-on-error'?: boolean }[];
    const build = steps.findIndex((step) => step.name === 'Build services');
    const smoke = steps.findIndex((step) => step.name === 'Boot the compiled API entrypoint');
    expect(build).toBeGreaterThanOrEqual(0);
    expect(smoke).toBeGreaterThan(build);
    expect(steps[smoke].run).toContain('sh ../../scripts/qa/check-api-boot.sh');
    expect(steps[smoke]['continue-on-error']).not.toBe(true);
  });

  it('primes the cache for every service image in the serialized chain', () => {
    const cacheScript = runtimeTier.steps.find(({ id }) => id === 'prime-cache')?.args?.join('\n') ?? '';

    for (const image of ['api', 'workspace-manager', 'preview-proxy', 'ai-gateway', 'worker', 'screenshotter']) {
      expect(cacheScript, `prime-cache must pull ${image}:latest`).toContain(image);
    }
  });
});
