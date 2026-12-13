import { setTimeout as delay } from 'node:timers/promises';

export type Placement = 'ready' | 'pending' | 'unschedulable' | 'unavailable';

export function placement(output: string): Placement {
  const [scheduled, reason, ready, phase] = output.split('|');

  if (scheduled === 'False' && reason === 'Unschedulable') {
    return 'unschedulable';
  }

  if (scheduled === 'True' && ready === 'True' && phase === 'Running') {
    return 'ready';
  }

  if (!output || phase === 'Pending' || phase === 'Running') {
    return 'pending';
  }

  return 'unavailable';
}

// Measure the allocation of the actual trial pod, before forwarding the model request.
export async function requirePlacement(read: () => Promise<Placement>, budget = 45_000) {
  const deadline = Date.now() + budget;

  let state: Placement;

  do {
    state = await read().catch(() => 'unavailable' as const);

    if (state === 'ready' && Date.now() <= deadline) {
      return;
    }

    if (state === 'unschedulable' || state === 'unavailable' || Date.now() >= deadline) {
      break;
    }

    await delay(Math.min(750, deadline - Date.now()));
  } while (Date.now() < deadline);
  throw new Error('Trial workspace before model request: ' + state);
}

export function displayedWorkspace(url: string, origin: string, path: string, ids: (string | null)[]) {
  const location = new URL(url);

  if (location.origin !== origin || location.pathname !== path || ids.length !== 1) {
    return undefined;
  }

  const id = ids[0];

  return id && /^[a-z0-9](?:[a-z0-9-]{0,51}[a-z0-9])?$/.test(id) ? id : undefined;
}
