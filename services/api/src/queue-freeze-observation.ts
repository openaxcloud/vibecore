// Qualification only. Use handles already scoped to the authorized Redis instance.
import type { DatabaseClient } from '@vibecore/database';
import type { Queue } from 'bullmq';

const names = ['deploy-jobs', 'workspace-jobs', 'enterprise-jobs'] as const;
const states = ['waiting', 'active', 'delayed', 'paused', 'prioritized', 'waiting-children'] as const;
type Handle = Pick<Queue, 'name' | 'getJobCounts' | 'getJobSchedulersCount'>;

/*
 * A single, immutable SQL record set per epoch. Redis reads are a sample;
 * they cannot authorize reopen independently of a persistent producer fence.
 */
export async function recordQueueObservation(db: DatabaseClient, epoch: bigint, queues: readonly Handle[]) {
  if (queues.length !== names.length || !names.every((name) => queues.some((queue) => queue.name === name))) {
    throw Error('QUEUE_INVENTORY_UNCONFIRMED');
  }

  const observations = await Promise.all(
    queues.map(async (queue) => {
      const counts = await queue.getJobCounts(...states);

      // BullMQ 5 counts the shared repeat sorted set, including legacy schedules.
      const repeat = await queue.getJobSchedulersCount();
      const values = [...states.map((state) => counts[state]), repeat];

      if (!values.every((n) => Number.isSafeInteger(n) && n >= 0)) {
        throw Error('QUEUE_COUNTS_UNCONFIRMED');
      }

      return { queue: queue.name, values };
    }),
  );
  await db.$transaction(async (tx) => {
    const gate = await tx.$queryRaw<
      { epoch: bigint }[]
    >`SELECT epoch FROM admission_v1.gate WHERE singleton AND NOT accepting AND epoch=${epoch} FOR SHARE`;

    if (gate.length !== 1) {
      throw Error('QUEUE_EPOCH_CHANGED');
    }

    for (const { queue, values } of observations) {
      const [waiting, active, delayed, paused, prioritized, children, repeat] = values;
      await tx.$executeRaw`INSERT INTO admission_v1.queue_observation
        (epoch,queue,waiting,active,delayed,paused,prioritized,waiting_children,repeatable)
        VALUES (${epoch},${queue},${waiting},${active},${delayed},${paused},${prioritized},${children},${repeat})`;
    }
  });
}
