import type { JSONValue, Message } from 'ai';
import { decoderLane } from '~/lib/runtime/agent-lane-writes';
import { latestStreamTerminal } from '~/lib/runtime/stream-terminal';
import type { AgentPatchProposal } from '~/lib/stores/workbench';
import type { ContextAnnotation } from '~/types/context';

export function readAgentLanes(annotations?: JSONValue[]) {
  type AgentLaneStreamState = {
    roleId: Extract<ContextAnnotation, { type: 'agentLaneStream' }>['roleId'];
    title?: string;
    text: string;
    status: 'running' | 'complete' | 'partial' | 'failed';
    summary?: string;
    terminalOutput?: unknown;
  };

  const lanes = new Map<string, AgentLaneStreamState>();

  for (const value of annotations ?? []) {
    if (!value || typeof value !== 'object' || !('type' in value) || value.type !== 'agentLaneStream') {
      continue;
    }

    const annotation = value as Extract<ContextAnnotation, { type: 'agentLaneStream' }>;

    const lane: AgentLaneStreamState = lanes.get(annotation.roleId) ?? {
      roleId: annotation.roleId,
      text: '',
      status: 'running',
    };

    if (annotation.kind === 'start') {
      lane.title = annotation.title ?? lane.title;
      lane.status = 'running';
    } else if (annotation.kind === 'delta') {
      lane.text += typeof annotation.text === 'string' ? annotation.text : '';
    } else if (annotation.kind === 'done') {
      lane.status = annotation.status ?? 'complete';
      lane.summary = annotation.summary;
      lane.terminalOutput = annotation;
    }

    lanes.set(annotation.roleId, lane);
  }

  return lanes.size > 0 ? [...lanes.values()] : undefined;
}

export function unfinishedSteps(steps?: readonly { status: string }[]) {
  return Array.isArray(steps) && steps.some(({ status }) => status === 'failed' || status === 'partial');
}

export function latestReplyNeedsRecovery(messages?: Message[]) {
  const reply = messages?.findLast(
    (message) => (message.role === 'user' || message.role === 'assistant') && !message.annotations?.includes('hidden'),
  );

  if (reply?.role !== 'assistant') {
    return false;
  }

  const terminal = latestStreamTerminal(reply.annotations, reply.id);

  const execution = reply.annotations?.find(
    (item) => item && typeof item === 'object' && 'type' in item && item.type === 'agentExecution',
  ) as Extract<ContextAnnotation, { type: 'agentExecution' }> | undefined;

  return Boolean(
    (terminal && terminal.status !== 'complete') ||
      unfinishedSteps(execution?.results) ||
      unfinishedSteps(readAgentLanes(reply.annotations)),
  );
}

export function refusedReplyIds(proposals: readonly { messageId: string; status: string }[]) {
  const ids = new Set<string>();

  for (const proposal of proposals) {
    if (proposal.status === 'failed' && proposal.messageId) {
      ids.add(decoderLane(proposal.messageId)?.messageId ?? proposal.messageId);
    }
  }

  return ids;
}

/** Only the latest visible reply can offer to bring its own request back into the composer. */
export function refusedRequest<T extends Message>(messages: T[] | undefined, refused: ReadonlySet<string>) {
  if (!messages) {
    return undefined;
  }

  const last = messages.findLastIndex(
    (m) => (m.role === 'assistant' || m.role === 'user') && !m.annotations?.includes('hidden'),
  );

  if (last < 1 || messages[last].role !== 'assistant') {
    return undefined;
  }

  const reply = messages[last];

  if (!refused.has(reply.id) && !emptyBuildReceipt(latestStreamTerminal(reply.annotations, reply.id))) {
    return undefined;
  }

  return messages.slice(0, last).findLast((m) => m.role === 'user' && !m.annotations?.includes('hidden'));
}

export function emptyBuildReceipt(terminal: ReturnType<typeof latestStreamTerminal>) {
  return terminal?.status === 'incomplete' && terminal.reason === 'no-files' && terminal.fileActions === 0;
}

export type WriteIssue = 'validation' | 'save' | 'unconfirmed';

/** A failed proposal alone cannot establish that validation refused it. */
export function replyWriteIssues(
  proposals: readonly Pick<AgentPatchProposal, 'messageId' | 'status' | 'validationDiagnostic'>[],
) {
  const issues = new Map<string, WriteIssue>();

  for (const proposal of proposals) {
    if (proposal.status !== 'failed' || !proposal.messageId) {
      continue;
    }

    const id = decoderLane(proposal.messageId)?.messageId ?? proposal.messageId;
    const stage = proposal.validationDiagnostic?.stageKey;

    const issue: WriteIssue =
      stage === 'workbenchRuntime.patch.stage.validation'
        ? 'validation'
        : stage === 'workbenchRuntime.patch.stage.save'
          ? 'save'
          : 'unconfirmed';

    const previous = issues.get(id);
    issues.set(id, previous && previous !== issue ? 'unconfirmed' : issue);
  }

  return issues;
}
