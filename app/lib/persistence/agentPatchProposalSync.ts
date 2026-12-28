/**
 * Server-sync helpers for the workbench AgentPatchProposal nanostore.
 *
 * The nanostore is the source of truth client-side; this module is a
 * write-through layer that mirrors non-terminal proposals to Postgres so
 * the queue survives a workbench reload. Terminal-state proposals
 * (accepted / rejected / reverted) are hard-deleted server-side — they
 * carry no further user action and the audit trail lives in
 * ProjectActivity separately.
 *
 * All calls are best-effort: a network failure logs and returns rather
 * than throwing, because the nanostore has already applied the update.
 * The server eventually catches up on the next mutation.
 */

import type { AgentPatchProposal } from '~/lib/stores/workbench';
import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('agent-patch-proposal-sync');

const TERMINAL_STATUSES = new Set(['accepted', 'rejected', 'reverted']);

export function isTerminalAgentPatchStatus(status: AgentPatchProposal['status']): boolean {
  return TERMINAL_STATUSES.has(status);
}

interface ListResponse {
  proposals: AgentPatchProposal[];
}

const COMMON_HEADERS = { accept: 'application/json' } as const;
const JSON_HEADERS = { ...COMMON_HEADERS, 'content-type': 'application/json' } as const;

function endpoint(projectId: string, proposalId?: string) {
  const base = `/api/projects/${encodeURIComponent(projectId)}/agent-patch-proposals`;
  return proposalId ? `${base}/${encodeURIComponent(proposalId)}` : base;
}

// An unavailable snapshot must not be interpreted as an empty queue during recovery.
export async function fetchOpenAgentPatchProposals(
  projectId: string,
  projectSignal?: AbortSignal,
): Promise<AgentPatchProposal[] | undefined> {
  if (projectSignal?.aborted) {
    return undefined;
  }

  const controller = new AbortController();
  const abort = () => controller.abort();
  const deadline = setTimeout(abort, 8_000);
  projectSignal?.addEventListener('abort', abort, { once: true });

  try {
    const response = await fetch(endpoint(projectId), {
      signal: controller.signal,
      credentials: 'include',
      headers: COMMON_HEADERS,
    });

    if (!response.ok) {
      logger.warn(`Failed to fetch agent patch proposals: ${response.status}`);
      return undefined;
    }

    const payload = (await response.json()) as ListResponse;

    return payload.proposals ?? [];
  } catch (error) {
    logger.warn('Failed to fetch agent patch proposals:', error);
    return undefined;
  } finally {
    clearTimeout(deadline);
    projectSignal?.removeEventListener('abort', abort);
  }
}

type Send = () => Promise<void>;
type PendingWrite = { next?: Send; done: Promise<void> };

const writes = new Map<string, PendingWrite>();

/*
 * Every update is a complete snapshot or a deletion. Never let a slow PUT
 * overtake a later decision. Keep only the newest waiting snapshot per URL.
 */
function persistLatest(url: string, send: Send): Promise<void> {
  const current = writes.get(url);

  if (current) {
    current.next = send;

    return current.done;
  }

  const pending: PendingWrite = { next: send, done: Promise.resolve() };
  writes.set(url, pending);
  pending.done = drain(url, pending);

  return pending.done;
}

async function drain(url: string, pending: PendingWrite) {
  try {
    while (pending.next) {
      const send = pending.next;
      pending.next = undefined;
      await send();
    }
  } finally {
    writes.delete(url);
  }
}

/**
 * Upsert one proposal. The id is the nanostore key (artifactId:actionId);
 * the route uses it verbatim so client and server stay 1:1.
 */
export async function putAgentPatchProposal(projectId: string, proposal: AgentPatchProposal): Promise<void> {
  const status = proposal.status;

  if (isTerminalAgentPatchStatus(status)) {
    /*
     * Terminal statuses should be deleted, not written. Callers route
     * terminal transitions through `deleteAgentPatchProposal`, but we
     * defend here so a misuse can't accidentally persist a row the
     * hydration would then load back into the review queue.
     */
    return deleteAgentPatchProposalRemote(projectId, proposal.id);
  }

  const url = endpoint(projectId, proposal.id);

  return persistLatest(url, async () => {
    try {
      const response = await fetch(url, {
        method: 'PUT',
        credentials: 'include',
        headers: JSON_HEADERS,
        body: JSON.stringify({
          artifactId: proposal.artifactId,
          messageId: proposal.messageId,
          actionId: proposal.actionId,
          filePath: proposal.filePath,
          relativePath: proposal.relativePath,
          originalContent: proposal.originalContent,
          proposedContent: proposal.proposedContent,
          hunks: proposal.hunks,
          status,
          error: proposal.error,
        }),
      });

      if (!response.ok) {
        logger.warn(`Failed to upsert agent patch proposal ${proposal.id}: ${response.status}`);
      }
    } catch (error) {
      logger.warn(`Failed to upsert agent patch proposal ${proposal.id}:`, error);
    }
  });
}

export async function deleteAgentPatchProposalRemote(projectId: string, proposalId: string): Promise<void> {
  const url = endpoint(projectId, proposalId);

  return persistLatest(url, async () => {
    try {
      const response = await fetch(url, {
        method: 'DELETE',
        credentials: 'include',
        headers: COMMON_HEADERS,
      });

      if (!response.ok) {
        logger.warn(`Failed to delete agent patch proposal ${proposalId}: ${response.status}`);
      }
    } catch (error) {
      logger.warn(`Failed to delete agent patch proposal ${proposalId}:`, error);
    }
  });
}
