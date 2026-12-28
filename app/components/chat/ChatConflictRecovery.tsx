import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { editableUserText } from './UserMessage';
import { stripInternalAgentScaffolding } from '~/lib/chat/agent-message-scaffolding';
import { matchesFirstIdea, type FirstIdeaProvenance } from '~/lib/chat/first-idea-provenance';
import { getPersistenceRuntimeCopy } from '~/lib/i18n/catalogs/persistence-runtime';
import { chatDraftKey, readChatDraft } from '~/lib/persistence/chat-conflict-draft';
import { observeChatConflict } from '~/lib/persistence/projectIdeMemory';

export function ChatConflictRecovery({
  host,
  projectId,
  viewerId,
  input,
}: {
  host: HTMLDivElement | null;
  projectId: string;
  viewerId?: string;
  input: string;
}) {
  const { i18n } = useTranslation();
  const copy = getPersistenceRuntimeCopy(i18n.resolvedLanguage ?? i18n.language);
  const key = chatDraftKey(projectId, viewerId);
  const dialog = useRef<HTMLDialogElement>(null);
  const composer = useRef(input);
  composer.current = input;

  const [blocked, setBlocked] = useState(false);

  const [stored, setStored] = useState(false);
  const [draft, setDraft] = useState(() => readChatDraft(key));

  useEffect(
    () =>
      observeChatConflict(projectId, (chat) => {
        const text = (chat.messages ?? []).flatMap((message) => {
          if (typeof message.content !== 'string') {
            return [];
          }

          if (message.role === 'user') {
            const { firstIdeaProvenance } = message as typeof message & { firstIdeaProvenance?: FirstIdeaProvenance };

            const binding = matchesFirstIdea(firstIdeaProvenance, message.id, message.content)
              ? firstIdeaProvenance
              : chat.firstProjectIdea;

            return [editableUserText(message.content, message.id, binding)];
          }

          if (message.role === 'assistant') {
            return [stripInternalAgentScaffolding(message.content)];
          }

          return [];
        });

        const local = [composer.current, ...text].filter(Boolean).join('\n\n');
        setDraft(local);
        setBlocked(true);

        // Never submit the draft, or use it as authoritative history after reload.
        try {
          if (key) {
            sessionStorage.setItem(key, local);
            setStored(true);
          }
        } catch {
          /* Available in this dialog even when storage is full. */
        }
      }),
    [projectId, key],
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
