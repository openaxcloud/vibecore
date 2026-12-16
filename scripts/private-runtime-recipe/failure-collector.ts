import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { attemptSuffix, readMarker, permitsFailureMarker } from './failure-marker.js';
import { cpuBudget, opaqueWorkspace, matchFailure, isFreshFailure } from './failure-scheduling.js';

export function failureCollector(
  env: NodeJS.ProcessEnv,
  temp: string,
  dir: string,
  namespace: string,
  salt: string,
  inventory: () => Promise<string>,
  output = 'runtime-diagnostics',
  budgetInventory?: () => Promise<[string, string]>,
) {
  if (!permitsFailureMarker(env)) {
    return async () => undefined;
  }

  const seen = new Set<string>();
  const uids = new Map<string, string>();

  async function poll() {
    for (const scenario of ['preview', 'terminal', 'static-running'] as const) {
      for (const retry of [0, 1, 2]) {
        const key = attemptSuffix(scenario, retry);
        const marker = join(dir, 'failure-' + key);

        if (seen.has(key) || !existsSync(marker)) {
          continue;
        }

        seen.add(key);

        const started = Date.now();

        const unknown = {
          retry,
          scheduling: 'unknown',
          categories: ['unknown'],
          requestedMilliCPU: null,
          relation: 'unknown',
          priorPodPresent: null,
        };

        let receipt: object = scenario === 'static-running' ? { retry, pendingSample: 'unknown' } : unknown;

        try {
          const failure = await readMarker(temp, dir, retry, scenario);

          if (isFreshFailure(failure, started)) {
            const raw = await inventory();
            const sampledAt = Date.now();

            if (isFreshFailure(failure, sampledAt)) {
              const list = JSON.parse(raw);
              if (scenario === 'static-running') {
                if (list.metadata?.continue || !Array.isArray(list.items)) continue;
                const match = matchFailure(list.items, namespace, salt, failure.tag);
                const targets = list.items.filter((p: { metadata: { uid?: string } }) => p.metadata.uid === match.uid);
                const meta = targets.length === 1 && targets[0].metadata;
                const labels = meta?.labels;
                const project = labels?.['vibecore.ai/project-id'];
                if (
                  match.uid &&
                  meta &&
                  !meta.deletionTimestamp &&
                  targets[0].status?.phase === 'Pending' &&
                  !targets[0].spec?.nodeName &&
                  project &&
                  labels['vibecore.ai/workspace-id'] === meta.name.slice(10) &&
                  opaqueWorkspace(salt, project) === failure.projectTag &&
                  match.receipt.scheduling === 'unschedulable' &&
                  match.receipt.categories.includes('cpu')
                ) {
                  receipt = { retry, pendingSample: 'cpu-at-sample', observedAt: failure.at, sampledAt };
                }
                continue;
              }
              const observation = matchFailure(
                list.items,
                namespace,
                salt,
                failure.tag,
                retry > 0 ? uids.get(attemptSuffix(scenario, retry - 1)) : undefined,
              );

              if (observation.uid) {
                uids.set(key, observation.uid);
              }

              receipt = { retry, failureAt: failure.at, sampledAt, ...observation.receipt };

              if (env.VC_FAILURE_CPU_BUDGET === '1' && budgetInventory) {
                const readStartedAt = Date.now();

                let budget = null;

                if (
                  typeof failure.projectTag === 'string' &&
                  /^[a-f0-9]{64}$/.test(failure.projectTag) &&
                  isFreshFailure(failure, readStartedAt)
                ) {
                  try {
                    const [nodeList, podList] = (await budgetInventory()).map((raw) => JSON.parse(raw));

                    if (
                      !nodeList.metadata?.continue &&
                      !podList.metadata?.continue &&
                      isFreshFailure(failure, Date.now())
                    ) {
                      budget = cpuBudget(
                        nodeList.items,
                        podList.items,
                        namespace,
                        salt,
                        failure.tag,
                        failure.projectTag,
                        observation.uid,
                      );
                    }
                  } catch {
                    /* Unavailable inventory cannot change the original receipt. */
                  }
                }

                receipt = { ...receipt, readStartedAt, readFinishedAt: Date.now(), cpuBudget: budget };
              }
            }
          }
        } finally {
          mkdirSync(output, { recursive: true });
          writeFileSync(join(output, 'workspace-scheduling-' + key + '.json'), JSON.stringify(receipt));
        }
      }
    }
  }

  return poll;
}
