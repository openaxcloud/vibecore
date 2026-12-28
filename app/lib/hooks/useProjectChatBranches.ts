/**
 * React surface for the Sprint 6 branching helpers (`chat-branches.ts`).
 *
 * `useProjectChatBranches(projectId)` returns the persisted conversations
 * for a project plus stable callbacks for the four branch operations the
 * agent panel needs:
 *
 *   - `fork(sourceId, messageId, options)` — create a new branch at a
 *     message and persist it through `saveProjectIdeMemory`.
 *   - `switchTo(conversationId)` — promote a branch to the active thread
 *     by archiving the current `chat.messages` into a conversation and
 *     reading the target conversation's messages into `chat.messages`.
 *   - `rename(conversationId, title)` — update the title.
 *   - `remove(conversationId)` — prune the branch + its descendants.
 *
 * Pure presentational helper — backed entirely by the projectIdeMemory
 * subscription so the rest of the agent panel reactively sees changes.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';

import {
  branchConversationFromMessage,
  buildBranchTree,
  pruneBranch,
  type BranchedConversation,
  type BranchNode,
} from '~/lib/chat/chat-branches';
import {
  getProjectIdeMemory,
  getProjectIdeMemorySync,
  saveProjectIdeMemory,
  subscribeProjectIdeMemory,
  type ProjectIdeMemory,
} from '~/lib/persistence/projectIdeMemory';

export interface UseProjectChatBranchesResult {
  conversations: BranchedConversation[];
  tree: BranchNode[];
  activeId: string | null;
  loading: boolean;
  failed: boolean;
  retry: () => void;
  fork: (
    sourceId: string,
    messageId: string,
    options?: { newConversationId?: string; newTitle?: string },
  ) => Promise<string | undefined>;
  switchTo: (conversationId: string) => Promise<boolean>;
  rename: (conversationId: string, title: string) => Promise<void>;
  remove: (conversationId: string) => Promise<void>;
}

function readConversations(memory: ProjectIdeMemory | undefined): BranchedConversation[] {
  const raw = memory?.chat?.conversations;

  if (!Array.isArray(raw)) {
    return [];
  }

  return raw as BranchedConversation[];
}

function makeId(): string {
  if (typeof globalThis !== 'undefined' && typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }

  return `branch-${Date.now()}-${Math.floor(Math.random() * 100_000).toString(36)}`;
}

export function useProjectChatBranches(projectId: string | undefined): UseProjectChatBranchesResult {
  const [snapshot, setSnapshot] = useState<{ projectId: string; memory?: ProjectIdeMemory }>();
  const [attempt, setAttempt] = useState(0);
  const currentSnapshot = snapshot?.projectId === projectId ? snapshot : undefined;
  const memory = currentSnapshot?.memory;
  const loading = Boolean(projectId && !currentSnapshot);
  const failed = Boolean(currentSnapshot && !memory);

  const retry = useCallback(() => {
    setSnapshot(undefined);
    setAttempt((value) => value + 1);
  }, []);

  useEffect(() => {
    if (!projectId) {
      return undefined;
    }

    let cancelled = false;

    const update = (next?: ProjectIdeMemory) => {
      if (!cancelled) {
        setSnapshot({ projectId, memory: next });
      }
    };

    getProjectIdeMemory(projectId).then(update, () => update());

    const unsubscribe = subscribeProjectIdeMemory(projectId, update);

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [projectId, attempt]);

  // Same-tab saves update the cache without firing a cross-tab storage event.
  const saveBranches = useCallback(async (id: string, patch: ProjectIdeMemory) => {
    await saveProjectIdeMemory(id, patch);

    const next = getProjectIdeMemorySync(id);

    if (next) {
      setSnapshot((previous) => (previous?.projectId === id ? { projectId: id, memory: next } : previous));
    }
  }, []);

  const activeId = memory?.chat?.messages?.length ? (memory.chat.id ?? `project:${projectId}`) : null;
  const conversations = useMemo(() => readConversations(memory), [memory]);
  const tree = useMemo(() => buildBranchTree(conversations), [conversations]);

  const fork = useCallback<UseProjectChatBranchesResult['fork']>(
    async (sourceId, messageId, options) => {
      if (!projectId) {
        return undefined;
      }

      /*
       * Read the authoritative cache at mutation time, not the lagging React
       * `memory` snapshot, so rapid successive branch ops don't lost-update.
       */
      const current = readConversations(getProjectIdeMemorySync(projectId) ?? memory);
      const source = current.find((conversation) => conversation.id === sourceId);

      if (!source) {
        return undefined;
      }

      const forked = branchConversationFromMessage({
        source,
        branchPointMessageId: messageId,
        newConversationId: options?.newConversationId ?? makeId(),
        newTitle: options?.newTitle,
      });

      if (!forked) {
        return undefined;
      }

      await saveBranches(projectId, {
        chat: { conversations: [...current, forked] },
      });

      return forked.id;
    },
    [projectId, memory, saveBranches],
  );

  const switchTo = useCallback<UseProjectChatBranchesResult['switchTo']>(
    async (conversationId) => {
      if (!projectId) {
        return false;
      }

      /*
       * Read the authoritative cache at mutation time, not the lagging React
       * `memory` snapshot, so rapid successive branch ops don't lost-update.
       */
      const current = readConversations(getProjectIdeMemorySync(projectId) ?? memory);
      const target = current.find((conversation) => conversation.id === conversationId);

      if (!target) {
        return false;
      }

      /*
       * Archive the OUTGOING active thread as a conversation entry before we
       * overwrite chat.messages with the target's, so the user can switch back.
       * The previous code computed these locals but never actually appended the
       * active thread to conversations[] — so switching away DISCARDED the active
       * messages (data loss) whenever the active thread wasn't already archived.
       */
      const liveMemory = getProjectIdeMemorySync(projectId) ?? memory;
      const activeMessages = liveMemory?.chat?.messages ?? [];
      const lastActiveId = activeMessages.length > 0 ? activeMessages[activeMessages.length - 1]?.id : undefined;
      const activeId = liveMemory?.chat?.id;
      const activeAlreadyArchived = activeId ? current.some((conversation) => conversation.id === activeId) : false;

      const deriveTitle = (messages: typeof activeMessages): string | undefined => {
        const firstUser = messages.find((message) => message.role === 'user');
        const text = typeof firstUser?.content === 'string' ? firstUser.content.trim() : '';

        return text ? text.slice(0, 80) : undefined;
      };

      const archiveEntry: BranchedConversation | undefined =
        activeMessages.length > 0 && !activeAlreadyArchived
          ? {
              id: activeId ?? makeId(),
              title: deriveTitle(activeMessages),
              messages: activeMessages,
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
              ...(lastActiveId ? { archivedFromMessageId: lastActiveId } : {}),
            }
          : undefined;

      const baseConversations = archiveEntry ? [...current, archiveEntry] : current;

      const nextConversations: BranchedConversation[] = baseConversations.map((conversation) => {
        /*
         * Sync the OUTGOING active thread's current messages back into its
         * matching conversation entry. After a previous switchTo(), chat.id
         * equals an already-archived conversation's id; the user then keeps
         * chatting, growing chat.messages, but the conversation entry still
         * holds the stale (shorter) message list. If we don't write the grown
         * messages back here, the upcoming clearMessages save replaces
         * chat.messages with the target's and the conversations[] entry is
         * never updated — so every message added on the active branch is lost.
         * We must do this even when activeAlreadyArchived is true (archiveEntry
         * is undefined in that case), since that's exactly when the entry exists
         * but is out of date.
         */
        if (
          activeId &&
          conversation.id === activeId &&
          conversation.id !== conversationId &&
          activeMessages.length > 0
        ) {
          return {
            ...conversation,
            messages: activeMessages,
            updatedAt: new Date().toISOString(),
            ...(lastActiveId ? { archivedFromMessageId: lastActiveId } : {}),
          };
        }

        if (conversation.id !== conversationId) {
          return conversation;
        }

        return { ...conversation, updatedAt: new Date().toISOString() };
      });

      await saveBranches(projectId, {
        chat: {
          id: target.id,
          messages: target.messages,
          clearMessages: true,
          conversations: nextConversations.map((conversation) => {
            if (conversation.id === target.id && lastActiveId) {
              return { ...conversation, archivedFromMessageId: lastActiveId };
            }

            return conversation;
          }),
        },
      });

      return true;
    },
    [projectId, memory, saveBranches],
  );

  const rename = useCallback<UseProjectChatBranchesResult['rename']>(
    async (conversationId, title) => {
      if (!projectId) {
        return;
      }

      /*
       * Read the authoritative cache at mutation time, not the lagging React
       * `memory` snapshot, so rapid successive branch ops don't lost-update.
       */
      const current = readConversations(getProjectIdeMemorySync(projectId) ?? memory);

      const next = current.map((conversation) =>
        conversation.id === conversationId
          ? { ...conversation, title, updatedAt: new Date().toISOString() }
          : conversation,
      );

      await saveBranches(projectId, { chat: { conversations: next } });
    },
    [projectId, memory, saveBranches],
  );

  const remove = useCallback<UseProjectChatBranchesResult['remove']>(
    async (conversationId) => {
      if (!projectId) {
        return;
      }

      /*
       * Read the authoritative cache at mutation time, not the lagging React
       * `memory` snapshot, so rapid successive branch ops don't lost-update.
       */
      const current = readConversations(getProjectIdeMemorySync(projectId) ?? memory);
      const next = pruneBranch(current, conversationId);

      await saveBranches(projectId, { chat: { conversations: next } });
    },
    [projectId, memory, saveBranches],
  );

  return { conversations, tree, activeId, loading, failed, retry, fork, switchTo, rename, remove };
}
