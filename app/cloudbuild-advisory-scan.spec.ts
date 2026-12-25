import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parse } from 'yaml';

const tiers = [
  [
    'runtime-tier',
    'push-images',
    ['api', 'workspace-manager', 'preview-proxy', 'ai-gateway', 'worker', 'screenshotter'],
  ],
  ['single-web', 'push-image', ['web']],
  ['admin-tier', 'push-image', ['admin']],
  ['workspace-agent', 'push-image', ['workspace-agent']],
] as const;

for (const [tier, push, images] of tiers) {
  const { steps } = parse(readFileSync(`infra/cloudbuild/${tier}.yaml`, 'utf8'));
  const scan = steps.find((step: { id: string }) => /^scan-images?$/.test(step.id));

  it(`${tier} waits for the registry push and stays advisory`, () => {
    expect(scan.waitFor).toEqual([push]);
    expect(scan.allowFailure).toBe(true);
  });

  for (const outcome of ['success', 'error', 'empty']) {
    it(`${tier} reports ${outcome} and attempts every published image`, () => {
      const prefix = 'europe-west9-docker.pkg.dev/demo/images/';
      const tag = tier === 'workspace-agent' ? 'sha-abc123' : 'abc123';
      const refs = images.map((image) => prefix + image + ':' + tag);

      const mock = `gcloud() {
        echo "CALL $5" >&2
        [[ "$1 $2 $3 $4" == "artifacts docker images scan" && "$6" == "--remote" && "$7" == "--location=europe" && "$8" == "--format=value(response.scan)" ]] || return 2
        if [[ "$5" == "$FIRST" ]]; then
          [[ "$OUTCOME" != error ]] || return 1
          [[ "$OUTCOME" != empty ]] || return 0
        fi
        echo projects/demo/locations/europe/scans/sample
      }
      export -f gcloud`;
      const args = scan.args.map((arg: string) =>
        arg
          .replaceAll('${_REGION}', 'europe-west9')
          .replaceAll('${_PROJECT}', 'demo')
          .replaceAll('${_REPO}', 'images')
          .replaceAll('${_SHORT_SHA}', 'abc123'),
      );
      const result = spawnSync('bash', ['-c', mock + '\nexec bash "$@"', 'test', ...args], {
        encoding: 'utf8',
        env: { PATH: process.env.PATH, FIRST: refs[0], OUTCOME: outcome },
      });
      expect(result.stderr.split('\n').filter((line) => line.startsWith('CALL '))).toEqual(
        refs.map((ref) => 'CALL ' + ref),
      );
      expect(result.status).toBe(outcome === 'success' ? 0 : 1);
    });
  }
}
