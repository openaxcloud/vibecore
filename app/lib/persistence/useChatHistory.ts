import { useStore } from '@nanostores/react';
import { generateId, type JSONValue, type Message } from 'ai';
import { atom } from 'nanostores';
import { useState, useEffect, useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useLoaderData, useNavigate, useSearchParams } from 'react-router';
import { toast } from 'react-toastify';
import { chatDraftKey, readChatDraft } from './chat-conflict-draft';
import {
  getMessages,
  getNextId,
  getUrlId,
  openDatabase,
  setMessages,
  duplicateChat,
  createChatFromMessages,
  getSnapshot,
  setSnapshot,
  type IChatMetadata,
} from './db';
import { getProjectIdeMemory, getProjectIdeMemorySync, saveProjectIdeMemory } from './projectIdeMemory';
import { chargementMemoireProjetEnEchec, nouvelEssaiMemoireProjet } from './projectMemoryLoadFailure';
import { completerFilSiVide } from './serveur-fil-projet';
import type { Snapshot } from './types';
import {
  getChatHistoryCopy,
  getChatHistorySafeError,
  resolveProjectAssistantDescription,
  type ChatHistoryErrorKey,
} from '~/lib/i18n/catalogs/chat-history';
import { runtimeAdapter } from '~/lib/runtime/RuntimeAdapterProvider';
import type { FileMap } from '~/lib/stores/files';
import { logStore } from '~/lib/stores/logs'; // Import logStore
import { workbenchStore } from '~/lib/stores/workbench';
import type { ContextAnnotation } from '~/types/context';
import { detectProjectCommands, createCommandActionsString, escapeBoltActionAttribute } from '~/utils/projectCommands';

export interface ChatHistoryItem {
  id: string;
  urlId?: string;
  description?: string;
  messages: Message[];
  timestamp: string;
  metadata?: IChatMetadata;
  historyCleared?: boolean;
}

const persistenceEnabled = !import.meta.env.VITE_DISABLE_PERSISTENCE;

/*
 * `db` is browser-only. Guard the top-level await so this module can be
 * imported during SSR without touching indexedDB (which is undefined in Node).
 */
export const db = persistenceEnabled && typeof indexedDB !== 'undefined' ? await openDatabase() : undefined;

export const chatId = atom<string | undefined>(undefined);
export const description = atom<string | undefined>(undefined);
export const chatMetadata = atom<IChatMetadata | undefined>(undefined);

function toRuntimePath(filePath: string) {
  if (filePath.startsWith(`${runtimeAdapter.workdir}/`)) {
    return filePath.slice(runtimeAdapter.workdir.length + 1);
  }

  return filePath.replace(/^\/+/, '');
}

const LOCAL_CHAT_WARNING_KEY = 'vibecore:local-chat-warning-ack';

/*
 * Standalone (non-project) chats are persisted only in this browser's
 * IndexedDB — unlike project chats, which sync to the API via
 * saveProjectIdeMemory. Server-side sync for standalone chats is not yet
 * built, so warn the user once per device that their history is device-local
 * and won't follow them to another browser/machine.
 */
function warnLocalChatPersistence(message: string) {
  if (typeof window === 'undefined') {
    return;
  }

  try {
    if (localStorage.getItem(LOCAL_CHAT_WARNING_KEY)) {
      return;
    }

    localStorage.setItem(LOCAL_CHAT_WARNING_KEY, '1');
  } catch {
    // localStorage may be unavailable (e.g. private mode); still show the toast once this session.
  }

  toast.info(message, {
    toastId: 'local-chat-persistence',
    autoClose: 8000,
  });
}

/** Keep the user-visible event log useful without persisting provider or storage exception details. */
function logSafeChatHistoryError(message: string) {
  console.error(message);
  logStore.logError(message);
}

/*
 * REPRENDRE LA CONVERSATION D'OÙ VIENT LE FIL RESTAURÉ.
 *
 * On restaurait le FIL sans reprendre la CONVERSATION. Sur un contexte neuf —
 * autre appareil, cache vidé, navigation privée — la banque serveur est la
 * SEULE à savoir de quelle conversation vient ce qui s'affiche. Personne ne le
 * notait : `ensureProjectAiConversation` ne trouvait donc aucun identifiant au
 * premier message suivant et en ouvrait une NEUVE, où
 * `syncProjectAiTranscript` repoussait la transcription ENTIÈRE. Le même fil se
 * retrouvait deux fois en base.
 *
 * ON ÉCRIT AU MÊME ENDROIT QUE `ensureProjectAiConversation` — le store
 * `chatMetadata` puis la mémoire de projet, dans le scope NU comme elle — pour
 * qu'il n'y ait qu'UNE autorité sur cet identifiant. Deux écritures dans deux
 * scopes se contrediraient en silence, ce qui est exactement le défaut voisin
 * relevé le 10/09 : `BaseChat` lit `workspace:<id>` pendant que le chat écrit
 * `projectId`, et sa lecture est donc toujours vide.
 *
 * La persistance est « au mieux » : l'adoption qui compte pour le prochain
 * envoi est celle du STORE, lu par `ensureProjectAiConversation` à chaque
 * appel. L'écriture disque ne sert qu'au rechargement suivant, et un échec ne
 * doit pas casser un affichage qui, lui, a réussi.
 */
function adopterLaConversationServeur(projectId: string, conversationId: string): void {
  chatMetadata.set({ ...(chatMetadata.get() ?? {}), aiConversationId: conversationId });

  void saveProjectIdeMemory(projectId, {
    chat: { metadata: { ...(chatMetadata.get() ?? {}), aiConversationId: conversationId } },
  }).catch((erreur) => {
    console.debug('[fil serveur] adoption non persistée, le store fait autorité pour ce tour', erreur);
  });
}

export function useChatHistory() {
  const { i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language ?? 'en';
  const copy = getChatHistoryCopy(language);

  const safeError = useCallback(
    (key: ChatHistoryErrorKey, error?: unknown) => getChatHistorySafeError(key, language, error),
    [language],
  );

  const navigate = useNavigate();
  const { id: mixedId, projectId, viewerId } = useLoaderData<{ id?: string; projectId?: string; viewerId?: string }>();
  const [searchParams] = useSearchParams();

  const resetRevision = useRef(0);

  // Toastify only checks active IDs. The global three-slot queue can also hold duplicates.
  const pendingSaveNotices = useRef(new Set<string>());

  const [archivedMessages, setArchivedMessages] = useState<Message[]>([]);
  const [initialMessages, setInitialMessages] = useState<Message[]>([]);
  const [ready, setReady] = useState<boolean>(false);
  const [urlId, setUrlId] = useState<string | undefined>();

  /*
   * Souscrit, pas lu au vol : c'est ce compteur qui rouvre la porte quand
   * l'utilisateur clique « réessayer ». Sans dépendance réactive, l'effet ne
   * serait jamais rejoué et le bouton ne ferait rien.
   */
  const essaiDemande = useStore(nouvelEssaiMemoireProjet);

  useEffect(() => {
    let active = true;

    const loadedRevision = resetRevision.current;

    if (!db && !projectId) {
      setReady(true);

      if (persistenceEnabled) {
        const message = safeError('chatHistory.error.persistenceUnavailable');
        logSafeChatHistoryError(message);
        toast.error(message);
      }

      return () => {
        active = false;
      };
    }

    if (projectId) {
      getProjectIdeMemory(projectId)
        .then(async (memory) => {
          if (!active || loadedRevision !== resetRevision.current) {
            return;
          }

          const projectChatId = memory.chat?.id ?? `project:${projectId}`;

          /*
           * After a refused edit, an explicitly empty server history wins over
           * the pre-conflict IndexedDB snapshot and the secondary transcript.
           */
          const emptyAfterConflict =
            memory.chat?.messages?.length === 0 && readChatDraft(chatDraftKey(projectId, viewerId)) !== null;
          const storedMessages = memory.chat?.messages?.length
            ? ({
                id: projectChatId,
                urlId: memory.chat.urlId,
                description: memory.chat.description,
                messages: memory.chat.messages,
                timestamp: memory.updatedAt ?? new Date().toISOString(),
                metadata: memory.chat.metadata,
              } satisfies ChatHistoryItem)
            : db && !emptyAfterConflict
              ? await getMessages(db, projectChatId).catch(() => undefined as unknown as ChatHistoryItem | undefined)
              : undefined;

          if (!active || loadedRevision !== resetRevision.current) {
            return;
          }

          const messages = storedMessages?.messages ?? [];

          setArchivedMessages(memory.chat?.archivedMessages ?? []);
          setInitialMessages(messages);

          /*
           * TROISIÈME BANQUE, en repli et SANS BLOQUER l'affichage.
           *
           * `setInitialMessages` vient d'être appelé : l'écran a déjà ce qu'il
           * a. On ne met la main sur le serveur que si les deux banques locales
           * n'ont rien donné — écriture cliente perdue dans une course, ou
           * contexte navigateur neuf sans IndexedDB.
           *
           * Délibérément après le rendu et non devant : un serveur lent doit
           * retarder le COMPLÉMENT du fil, jamais son affichage.
           */
          /*
           * An explicit clear is authoritative even before the new server id exists.
           * An ordinary empty cache must still be eligible for server recovery.
           */
          if (!emptyAfterConflict && !storedMessages?.historyCleared) {
            void completerFilSiVide(
              messages,
              projectId,
              (messages) => {
                if (active && loadedRevision === resetRevision.current) {
                  setInitialMessages(messages);
                }
              },
              undefined,
              (conversationId) => {
                if (active && loadedRevision === resetRevision.current) {
                  adopterLaConversationServeur(projectId, conversationId);
                }
              },
              () => chatMetadata.get()?.aiConversationId,
            );
          }

          setUrlId(storedMessages?.urlId);
          description.set(
            resolveProjectAssistantDescription(
              storedMessages?.description ?? memory.chat?.description,
              projectChatId,
              projectId,
              language,
            ),
          );
          chatId.set(projectChatId);
          chargementMemoireProjetEnEchec.set(false);
          chatMetadata.set(storedMessages?.metadata ?? memory.chat?.metadata);

          if (!storedMessages && db) {
            await setMessages(
              db,
              projectChatId,
              [],
              undefined,
              copy['chatHistory.fallback.projectAssistant'],
              undefined,
              memory.chat?.metadata,
            );
          }

          if (active && loadedRevision === resetRevision.current) {
            setReady(true);
          }
        })
        .catch((error) => {
          if (!active || loadedRevision !== resetRevision.current) {
            return;
          }

          const message = safeError('chatHistory.error.loadProjectMemory', error);
          logSafeChatHistoryError(message);
          toast.error(message, {
            toastId: `project-ide-memory-load-${projectId}`,
          });
          chargementMemoireProjetEnEchec.set(true);
          chatId.set(`project:${projectId}`);
          description.set(copy['chatHistory.fallback.projectAssistant']);
          setReady(true);
        });
    } else if (mixedId) {
      warnLocalChatPersistence(copy['chatHistory.warning.localOnly']);
      Promise.all([
        getMessages(db!, mixedId),
        getSnapshot(db!, mixedId), // Fetch snapshot from DB
      ])
        .then(async ([storedMessages, snapshot]) => {
          if (!active) {
            return;
          }

          if (storedMessages && storedMessages.messages.length > 0) {
            /*
             * const snapshotStr = localStorage.getItem(`snapshot:${mixedId}`); // Remove localStorage usage
             * const snapshot: Snapshot = snapshotStr ? JSON.parse(snapshotStr) : { chatIndex: 0, files: {} }; // Use snapshot from DB
             */
            const validSnapshot = snapshot || { chatIndex: '', files: {} }; // Ensure snapshot is not undefined
            const summary = validSnapshot.summary;

            const rewindId = searchParams.get('rewindTo');

            let startingIdx = -1;

            const endingIdx = rewindId
              ? storedMessages.messages.findIndex((m) => m.id === rewindId) + 1
              : storedMessages.messages.length;

            /*
             * Coerce both sides to string: chatIndex is a message id (string)
             * today, but snapshots persisted under the old numeric schema would
             * never match `m.id === <number>` and silently discard a valid
             * snapshot (losing the archived-message split).
             */
            const snapshotIndex = storedMessages.messages.findIndex(
              (m) => String(m.id) === String(validSnapshot.chatIndex),
            );

            if (snapshotIndex >= 0 && snapshotIndex < endingIdx) {
              startingIdx = snapshotIndex;
            }

            if (snapshotIndex > 0 && storedMessages.messages[snapshotIndex].id === rewindId) {
              startingIdx = -1;
            }

            let filteredMessages = storedMessages.messages.slice(startingIdx + 1, endingIdx);
            let archivedMessages: Message[] = [];

            if (startingIdx >= 0) {
              archivedMessages = storedMessages.messages.slice(0, startingIdx + 1);
            }

            setArchivedMessages(archivedMessages);

            if (startingIdx > 0) {
              const files = Object.entries(validSnapshot?.files || {})
                .map(([key, value]) => {
                  if (value?.type !== 'file') {
                    return null;
                  }

                  return {
                    content: value.content,
                    path: key,
                  };
                })
                .filter((x): x is { content: string; path: string } => !!x); // Type assertion

              const projectCommands = await detectProjectCommands(files);

              if (!active) {
                return;
              }

              // Call the modified function to get only the command actions string
              const commandActionsString = createCommandActionsString(projectCommands);

              filteredMessages = [
                {
                  id: generateId(),
                  role: 'user',
                  content: copy['chatHistory.restore.userPrompt'],
                  annotations: ['no-store', 'hidden'],
                },
                {
                  id: storedMessages.messages[snapshotIndex].id,
                  role: 'assistant',

                  // Combine followup message and the artifact with files and command actions
                  content: `${copy['chatHistory.restore.assistantIntro']}
                  <boltArtifact id="restored-project-setup" title="${escapeBoltActionAttribute(copy['chatHistory.restore.artifactTitle'])}" type="bundled">
                  ${Object.entries(snapshot?.files || {})
                    .map(([key, value]) => {
                      if (value?.type === 'file') {
                        return `
                      <boltAction type="file" filePath="${escapeBoltActionAttribute(key)}">
${value.content}
                      </boltAction>
                      `;
                      } else {
                        return ``;
                      }
                    })
                    .join('\n')}
                  ${commandActionsString} 
                  </boltArtifact>
                  `, // Added commandActionsString, followupMessage, updated id and title
                  annotations: [
                    'no-store',
                    ...(summary
                      ? [
                          {
                            chatId: storedMessages.messages[snapshotIndex].id,
                            type: 'chatSummary',
                            summary,
                          } satisfies ContextAnnotation,
                        ]
                      : []),
                  ],
                },

                // Remove the separate user and assistant messages for commands
                /*
                 *...(commands !== null // This block is no longer needed
                 *  ? [ ... ]
                 *  : []),
                 */
                ...filteredMessages,
              ];
              restoreSnapshot(mixedId, validSnapshot);
            }

            setInitialMessages(filteredMessages);

            setUrlId(storedMessages.urlId);
            description.set(storedMessages.description);
            chatId.set(storedMessages.id);
            chatMetadata.set(storedMessages.metadata);
          } else {
            navigate('/', { replace: true });
          }

          setReady(true);
        })
        .catch((error) => {
          if (!active) {
            return;
          }

          const message = safeError('chatHistory.error.loadChat', error);
          logSafeChatHistoryError(message);
          toast.error(message);

          // Without this the UI stays stuck on the loading state forever after a load failure.
          setReady(true);
        });
    } else {
      // Handle case where there is no mixedId (e.g., new chat)
      warnLocalChatPersistence(copy['chatHistory.warning.localOnly']);
      setReady(true);
    }

    // Old reads may still settle after navigation, retry or unmount.
    return () => {
      active = false;
    };
  }, [essaiDemande, mixedId, projectId, viewerId, db, navigate, searchParams, copy, safeError]);

  const takeSnapshot = useCallback(
    async (chatIdx: string, files: FileMap, id?: string, chatSummary?: string) => {
      if (!id || !db) {
        return;
      }

      const snapshot: Snapshot = {
        chatIndex: chatIdx,
        files,
        summary: chatSummary,
      };

      // localStorage.setItem(`snapshot:${id}`, JSON.stringify(snapshot)); // Remove localStorage usage
      try {
        await setSnapshot(db, id, snapshot);
      } catch (error) {
        const message = safeError('chatHistory.error.saveSnapshot', error);
        logSafeChatHistoryError(message);
        toast.error(message);
      }
    },
    [db, safeError],
  );

  const restoreSnapshot = useCallback(
    async (id: string, snapshot?: Snapshot) => {
      // const snapshotStr = localStorage.getItem(`snapshot:${id}`); // Remove localStorage usage
      const validSnapshot = snapshot || { chatIndex: '', files: {} };

      if (!validSnapshot?.files) {
        return;
      }

      /*
       * forEach(async …) fired every dir-create and file-write concurrently and
       * unordered: files could be written before their parent directory existed
       * and any rejection became an unhandled promise. Create all directories
       * first, then write files, sequentially, so parents exist and errors surface.
       */
      try {
        for (const [key, value] of Object.entries(validSnapshot.files)) {
          if (value?.type === 'folder') {
            await runtimeAdapter.createDirectory(toRuntimePath(key));
          }
        }

        for (const [key, value] of Object.entries(validSnapshot.files)) {
          if (value?.type === 'file') {
            await runtimeAdapter.writeFile(toRuntimePath(key), value.content);
          }
        }
      } catch (error) {
        const message = safeError('chatHistory.error.restoreSnapshot', error);
        logSafeChatHistoryError(message);
        toast.error(message, { toastId: `chat-snapshot-restore-${id}` });
      }

      // workbenchStore.files.setKey(snapshot?.files)
    },
    [safeError],
  );

  return {
    ready: projectId ? ready : !mixedId || ready,
    initialMessages,
    updateChatMestaData: async (metadata: IChatMetadata) => {
      const id = chatId.get();

      if (!db || !id) {
        return;
      }

      try {
        await setMessages(db, id, initialMessages, urlId, description.get(), undefined, metadata);
        chatMetadata.set(metadata);
      } catch (error) {
        const message = safeError('chatHistory.error.updateMetadata', error);
        logSafeChatHistoryError(message);
        toast.error(message);
      }
    },
    clearProjectHistory: async (metadata: IChatMetadata) => {
      if (!projectId || !db) {
        throw Object.assign(new Error(), { code: 'CHAT_RESET_STORAGE_UNAVAILABLE' });
      }

      resetRevision.current++;
      setArchivedMessages([]);

      /*
       * Queue the transaction now, before any later send can write its own row.
       * setMessages resolves on transaction completion. Its next nonempty put
       * replaces the marker as well as the transcript.
       */
      const id = getProjectIdeMemorySync(projectId)?.chat?.id ?? `project:${projectId}`;
      await setMessages(db, id, [], urlId, description.get(), undefined, metadata, true);
    },
    storeMessageHistory: async (messages: Message[], canClear?: () => boolean) => {
      const revision = resetRevision.current;

      if (!db && !projectId) {
        return;
      }

      const { firstArtifact } = workbenchStore;
      messages = messages.filter((m) => !m.annotations?.includes('no-store'));

      // Queued writes can finish after another project has populated the singleton chat stores.
      const projectChat = projectId ? getProjectIdeMemorySync(projectId)?.chat : undefined;
      const projectChatId = projectId ? (projectChat?.id ?? `project:${projectId}`) : undefined;

      const reportSaveFailure = (error: unknown) => {
        const message = safeError('chatHistory.error.persistProjectMemory', error);
        logSafeChatHistoryError(message);

        // A failed clear is distinct from a failed save, even when the copy is identical.
        const key = JSON.stringify([viewerId, projectId, projectChatId, messages.length === 0, message]);
        const notices = pendingSaveNotices.current;

        if (!notices.has(key)) {
          notices.add(key);
          toast.error(message, {
            onClose: () => {
              notices.delete(key);
            },
          });
        }
      };

      const readMetadata = () =>
        projectId
          ? (getProjectIdeMemorySync(projectId)?.chat?.metadata ??
            (chatId.get() === projectChatId ? chatMetadata.get() : undefined))
          : chatMetadata.get();
      const readDescription = () =>
        projectId && chatId.get() !== projectChatId ? projectChat?.description : description.get();

      if (messages.length === 0) {
        if (projectId) {
          const finalChatId = projectChatId!;

          /*
           * VIDER AUSSI LA DEUXIÈME BANQUE.
           *
           * La restauration lit la mémoire de projet, puis IndexedDB quand
           * elle est vide. Un fil effacé n'était vidé QUE dans la mémoire :
           * au rechargement, IndexedDB rendait les quatre messages et
           * l'ancien identifiant de conversation — mesuré le 06/09 (sonde
           * probe-clear.mjs) : « Effacer l'historique » tenait jusqu'au
           * rechargement, puis tout revenait.
           */
          if (db) {
            await setMessages(
              db,
              finalChatId,
              [],
              urlId,
              readDescription() ?? copy['chatHistory.fallback.projectAssistant'],
              undefined,
              readMetadata(),
              Boolean(canClear),
            ).catch((error) => {
              logSafeChatHistoryError(safeError('chatHistory.error.persistProjectMemory', error));
            });
          }

          /*
           * A turn can be accepted while the IndexedDB transaction is pending.
           * The reset already cleared project memory before creating the thread.
           */
          if (revision !== resetRevision.current || (canClear && !canClear())) {
            return;
          }

          await saveProjectIdeMemory(projectId, {
            chat: {
              id: finalChatId,
              urlId,
              description: readDescription() ?? copy['chatHistory.fallback.projectAssistant'],
              metadata: readMetadata(),
              messages: [],
              clearMessages: true,
              archivedMessages: canClear ? [] : archivedMessages,
            },
          }).catch(reportSaveFailure);
        }

        return;
      }

      let _urlId = urlId;

      if (!projectId && !urlId && firstArtifact?.id) {
        const urlId = await getUrlId(db!, firstArtifact.id);
        _urlId = urlId;
        navigateChat(urlId);
        setUrlId(urlId);
      }

      let chatSummary: string | undefined = undefined;

      const lastMessage = messages[messages.length - 1];

      if (lastMessage.role === 'assistant') {
        const annotations = lastMessage.annotations as JSONValue[];

        const filteredAnnotations = (annotations?.filter(
          (annotation: JSONValue) =>
            annotation && typeof annotation === 'object' && Object.keys(annotation).includes('type'),
        ) || []) as { type: string; value: any } & { [key: string]: any }[];

        if (filteredAnnotations.find((annotation) => annotation.type === 'chatSummary')) {
          chatSummary = filteredAnnotations.find((annotation) => annotation.type === 'chatSummary')?.summary;
        }
      }

      // Assign a standalone chat its ID before its first snapshot.
      if (!projectId && initialMessages.length === 0 && !chatId.get()) {
        const nextId = await getNextId(db!);
        chatId.set(nextId);

        if (!urlId) {
          navigateChat(nextId);
        }
      }

      const finalChatId = projectChatId ?? chatId.get();

      // Workbench files and the displayed title belong to the current editor.
      if (!projectId || chatId.get() === finalChatId) {
        takeSnapshot(messages[messages.length - 1].id, workbenchStore.files.get(), finalChatId, chatSummary);

        if (!readDescription() && firstArtifact?.title) {
          description.set(firstArtifact.title);
        }
      }

      if (!finalChatId) {
        const message = safeError('chatHistory.error.missingChatId');
        logSafeChatHistoryError(message);
        toast.error(message);

        return;
      }

      if (db) {
        await setMessages(
          db,
          finalChatId, // Use the potentially updated chatId
          [...archivedMessages, ...messages],
          _urlId, // freshly-computed urlId; outer `urlId` state is still stale this render
          readDescription(),
          undefined,
          readMetadata(),
        );
      }

      if (projectId && revision === resetRevision.current) {
        await saveProjectIdeMemory(projectId, {
          chat: {
            id: finalChatId,
            urlId: _urlId,
            description: readDescription(),
            metadata: readMetadata(),
            messages: [...archivedMessages, ...messages],

            /*
             * This is the authoritative full message list, so REPLACE rather than
             * union-merge. Without clearMessages the merge unions existing ∪
             * incoming, so a rewind / message-delete (a shorter list) never
             * removed anything and the deleted messages silently reappeared on
             * reload.
             */
            clearMessages: true,
            archivedMessages,
          },
        }).catch(reportSaveFailure);
      }
    },
    duplicateCurrentChat: async (listItemId: string) => {
      if (!db || (!mixedId && !listItemId)) {
        return;
      }

      try {
        const newId = await duplicateChat(db, mixedId || listItemId);
        navigate(`/chat/${newId}`);
        toast.success(copy['chatHistory.success.duplicated']);
      } catch (error) {
        const message = safeError('chatHistory.error.duplicate', error);
        logSafeChatHistoryError(message);
        toast.error(message);
      }
    },
    importChat: async (description: string, messages: Message[], metadata?: IChatMetadata) => {
      if (!db) {
        return;
      }

      try {
        const newId = await createChatFromMessages(db, description, messages, metadata);
        window.location.href = `/chat/${newId}`;
        toast.success(copy['chatHistory.success.imported']);
      } catch (error) {
        const message = safeError('chatHistory.error.import', error);
        logSafeChatHistoryError(message);
        toast.error(message);
      }
    },
    exportChat: async (id = urlId) => {
      if (!db || !id) {
        return;
      }

      try {
        const chat = await getMessages(db, id);

        // getMessages resolves undefined for an unknown id; guard before dereferencing.
        if (!chat) {
          toast.error(safeError('chatHistory.error.exportNotFound'));
          return;
        }

        const chatData = {
          messages: chat.messages,
          description: chat.description,
          exportDate: new Date().toISOString(),
        };

        const blob = new Blob([JSON.stringify(chatData, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${copy['chatHistory.export.filePrefix']}-${new Date().toISOString()}.json`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
      } catch (error) {
        const message = safeError('chatHistory.error.export', error);
        logSafeChatHistoryError(message);
        toast.error(message);
      }
    },
  };
}

function navigateChat(nextId: string) {
  /*
   * Update the address bar without going through the Remix router. We're
   * called mid-`storeMessageHistory` — Remix `navigate()` would treat the
   * new `/chat/:id` as a route transition, remount <Chat />, and lose the
   * in-flight save (snapshot + setMessages haven't completed yet). The
   * chat ID is also a server-generated alias for an already-loaded chat,
   * not a different route, so `history.replaceState` is the semantically
   * correct tool here: same view, freshened URL.
   */
  const url = new URL(window.location.href);
  url.pathname = `/chat/${nextId}`;

  window.history.replaceState({}, '', url);
}
