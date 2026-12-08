import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readMarker, permitsFailureMarker } from './failure-marker.js';
import { matchFailure, isFreshFailure } from './failure-scheduling.js';

export function failureCollector(
  env: NodeJS.ProcessEnv,
  temp: string,
  dir: string,
  namespace: string,
  salt: string,
  inventory: () => Promise<string>,
  output = 'runtime-diagnostics',
) {
  if (!permitsFailureMarker(env)) return async () => undefined;
  const seen = new Set<number>();
  const uids = new Map<number, string>();

  let pending: Promise<void> | undefined;

  async function poll() {
    for (const retry of [0, 1, 2]) {
      const marker = join(dir, 'failure-' + retry);

      if (seen.has(retry) || !existsSync(marker)) {
        continue;
      }

      seen.add(retry);

      const started = Date.now();

      const unknown = {
        retry,
        scheduling: 'unknown',
        categories: ['unknown'],
        requestedMilliCPU: null,
        relation: 'unknown',
        priorPodPresent: null,
      };

      let receipt: object = unknown;

      try {
        const failure = await readMarker(temp, dir, retry);

        if (isFreshFailure(failure, started)) {
          const raw = await inventory();
          const sampledAt = Date.now();

          if (isFreshFailure(failure, sampledAt)) {
            const observation = matchFailure(JSON.parse(raw).items, namespace, salt, failure.tag, uids.get(retry - 1));

            if (observation.uid) {
              uids.set(retry, observation.uid);
            }

            receipt = { retry, failureAt: failure.at, sampledAt, ...observation.receipt };
          }
        }
      } finally {
        mkdirSync(output, { recursive: true });
        writeFileSync(join(output, 'workspace-scheduling-' + retry + '.json'), JSON.stringify(receipt));
      }
    }
  }

  return poll;
}
