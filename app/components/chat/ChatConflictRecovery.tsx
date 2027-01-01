import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { editableUserText } from './UserMessage';
import { stripInternalAgentScaffolding } from '~/lib/chat/agent-message-scaffolding';
import { matchesFirstIdea, type FirstIdeaProvenance } from '~/lib/chat/first-idea-provenance';
import { getPersistenceRuntimeCopy } from '~/lib/i18n/catalogs/persistence-runtime';
import { chatDraftKey, readChatDraft } from '~/lib/persistence/chat-conflict-draft';
import { observeChatConflict } from '~/lib/persistence/projectIdeMemory';

export type PromptAck = {
  projectId: string;
  viewerId: string;
  conversationId: string;
  messageId: string;
  content: string;
};

type RecoveryProps = {
  conversationId?: string;
  ack?: PromptAck;
  host: HTMLDivElement | null;
  projectId: string;
  viewerId?: string;
  input: string;
};

export function ChatConflictRecovery(props: RecoveryProps) {
  const scope = JSON.stringify([props.projectId, props.viewerId, props.conversationId]);

  return <ScopedRecovery key={scope} {...props} />;
}

function ScopedRecovery({ ack, host, projectId, viewerId, input, conversationId }: RecoveryProps) {
  const { i18n } = useTranslation();
  const copy = getPersistenceRuntimeCopy(i18n.resolvedLanguage ?? i18n.language);
  const key = chatDraftKey(projectId, viewerId, conversationId);
  const dialog = useRef<HTMLDialogElement>(null);
  const composer = useRef(input);
  const refreshInput = useRef<() => void>();
  useLayoutEffect(() => {
    composer.current = input;
    refreshInput.current?.();
  }, [input]);

  const latestAck = useRef(ack);
  const reconcile = useRef<(receipt: PromptAck) => void>();

  useEffect(() => {
    latestAck.current = ack;

    if (ack) {
      reconcile.current?.(ack);
    }
  }, [ack]);

  const [blocked, setBlocked] = useState(false);

  const [stored, setStored] = useState(false);
  const [draft, setDraft] = useState(() => readChatDraft(key));
  const visibleDraft = useRef(draft);
  visibleDraft.current = draft;

  useLayoutEffect(
    () =>
      observeChatConflict(
        projectId,
        (chat, confirmed) => {
          const text = (chat.messages ?? []).flatMap<{ text: string; id?: string; content?: string }>((message) => {
            if (typeof message.content !== 'string') {
              return [];
            }

            if (message.role === 'user') {
              const { firstIdeaProvenance } = message as typeof message & { firstIdeaProvenance?: FirstIdeaProvenance };

              const binding = matchesFirstIdea(firstIdeaProvenance, message.id, message.content)
                ? firstIdeaProvenance
                : chat.firstProjectIdea;

              return [
                {
                  text: editableUserText(message.content, message.id, binding),
                  id: message.id,
                  content: message.content,
                },
              ];
            }

            if (message.role === 'assistant') {
              return [{ text: stripInternalAgentScaffolding(message.content) }];
            }

            return [];
          });

          // Keep the old string opaque. Never infer an identity for it or the composer.
          const inputAtConflict = composer.current;
          const draftConversation = chat.metadata?.aiConversationId;
          const previous = visibleDraft.current;

          const format = (omit?: string) =>
            [
              previous,
              inputAtConflict,
              composer.current !== inputAtConflict ? composer.current : undefined,
              ...text.filter((part) => !omit || part.id !== omit).map((part) => part.text),
            ]
              .filter(Boolean)
              .join('\n\n');

          const save = (value: string, expected: string | null | undefined) => {
            setDraft(value);

            try {
              if (key && expected !== undefined && sessionStorage.getItem(key) === expected) {
                sessionStorage.setItem(key, value);
                setStored(true);

                return true;
              }
            } catch {
              // The dialog remains available even when storage is full.
            }

            setStored(false);

            return false;
          };

          setBlocked(true);

          /*
           * Transcript sync may finish after the refused IDE save. Only reconcile
           * this in-memory conflict, never strings recovered on a subsequent mount.
           */
          const matches = (receipt: PromptAck) =>
            viewerId &&
            receipt.viewerId === viewerId &&
            receipt.projectId === projectId &&
            receipt.conversationId === conversationId &&
            receipt.conversationId === draftConversation &&
            confirmed?.has(receipt.messageId) &&
            text.some((part) => part.id === receipt.messageId && part.content === receipt.content);

          const current = latestAck.current;

          let omitted = current && matches(current) ? current.messageId : undefined;
          let expected: string | null | undefined = previous;

          /*
           * Rebuild from the original snapshot and the latest editor value.
           * Never reclaim a storage slot another writer has changed.
           */
          const refresh = () => {
            const value = format(omitted);
            expected = save(value, expected) ? value : undefined;
          };

          refreshInput.current = refresh;

          reconcile.current = (receipt) => {
            if (!omitted && matches(receipt)) {
              omitted = receipt.messageId;
              refresh();
            }
          };
          refresh();
        },
        viewerId,
        conversationId,
      ),
    [projectId, viewerId, conversationId, key],
  );

  useEffect(() => {
    if (blocked) {
      dialog.current?.showModal();
    }
  }, [blocked]);

  if (draft === null) {
    return null;
  }

  return (
    <>
      {host &&
        createPortal(
          <button
            className="self-start rounded-lg text-sm font-medium text-bolt-elements-textPrimary min-h-[44px] px-2"
            type="button"
            onClick={() => dialog.current?.showModal()}
          >
            <span className="i-ph:note-pencil mr-1" aria-hidden />
            {copy['persistence.ide.localDraft']}
          </button>,
          host,
        )}
      <dialog
        ref={dialog}
        aria-labelledby="chat-conflict-title"
        className="m-auto rounded-xl w-[30rem] max-w-[92vw] bg-bolt-elements-background-depth-1 text-bolt-elements-textPrimary p-5"
      >
        <h2 id="chat-conflict-title" className="font-semibold">
          {blocked ? copy['persistence.ide.chatConflict'] : copy['persistence.ide.localDraft']}
        </h2>
        {blocked && <p className="my-3">{copy[stored ? 'persistence.ide.savedDraft' : 'persistence.ide.keepDraft']}</p>}
        {draft ? (
          <textarea
            aria-label={copy['persistence.ide.localDraft']}
            className="my-3 w-full bg-transparent border rounded p-2"
            rows={6}
            readOnly
            value={draft}
            onFocus={(event) => event.currentTarget.select()}
          />
        ) : (
          <p>{copy['persistence.ide.deletion']}</p>
        )}
        <div className="flex flex-wrap gap-2">
          {blocked ? (
            <button
              type="button"
              className="min-h-11 rounded-lg px-3 bg-blue-700 text-white"
              onClick={() => window.location.reload()}
            >
              {copy['persistence.ide.reopen']}
            </button>
          ) : (
            <button
              type="button"
              className="min-h-11 px-3"
              onClick={() => {
                if (key) {
                  sessionStorage.removeItem(key);
                }

                setDraft(null);
              }}
            >
              {copy['persistence.ide.removeDraft']}
            </button>
          )}
          <button type="button" className="min-h-11 px-3" onClick={() => dialog.current?.close()}>
            {copy['persistence.ide.close']}
          </button>
        </div>
      </dialog>
    </>
  );
}
