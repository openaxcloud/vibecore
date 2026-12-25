import { readFileSync } from 'node:fs';

function records(list, kind) {
  if (
    !['List', kind + 'List'].includes(list?.kind) ||
    list.metadata?.continue ||
    list.metadata?.remainingItemCount ||
    !Array.isArray(list.items)
  ) {
    throw Error('Incomplete inventory');
  }

  const seen = new Set();

  for (const item of list.items) {
    const name = item?.metadata?.name;

    if (
      item?.kind !== kind ||
      item.apiVersion !== 'postgresql.cnpg.io/v1' ||
      item.metadata?.namespace !== 'project-databases' ||
      typeof name !== 'string' ||
      !name ||
      seen.has(name)
    ) {
      throw Error('Unexpected object');
    }

    seen.add(name);
  }

  return list.items;
}

try {
  const { clusters, schedules } = JSON.parse(readFileSync(0, 'utf8'));
  const targets = new Map(records(clusters, 'Cluster').map((item) => [item.metadata.name, item]));

  const report = records(schedules, 'ScheduledBackup').map((item) => {
    const target = item.spec?.cluster?.name;

    if (typeof target !== 'string' || !target) {
      throw Error('Unknown target');
    }

    const cluster = targets.get(target);

    let state = 'present';

    if (item.metadata.deletionTimestamp || cluster?.metadata.deletionTimestamp) {
      state = 'deleting';
    } else if (!cluster) {
      state = 'unmatched';
    }

    return { schedule: item.metadata.name, target, state };
  });
  console.log(JSON.stringify({ namespace: 'project-databases', report }));
} catch {
  console.error('Cannot compare these inventories. Provide complete CNPG lists for project-databases.');
  process.exitCode = 1;
}
