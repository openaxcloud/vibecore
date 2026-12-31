import type { Message } from 'ai';
import { Fragment } from 'react';
import { forwardRef, useState } from 'react';
import type { ForwardedRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router';
import { toast } from 'react-toastify';
import { AssistantMessage } from './AssistantMessage';
import { FinDeTour } from './FinDeTour';
import { UserMessage } from './UserMessage';
import { fautIlMontrerLAgentEnEcriture } from './agent-typing-state';
import { corpsDuMessage } from './corps-du-message';
import {
  fusionnerLesStatistiques,
  leBlocAQuelqueChoseAMontrer,
  statistiquesDuTour,
  type PointDeRestauration,
} from './fin-de-tour';
import type { WriteIssue } from './project-reply';
import type { FirstIdeaProvenance } from '~/lib/chat/first-idea-provenance';
import { getChatResidualsCopy } from '~/lib/i18n/catalogs/chat-residuals';
import { forkChat } from '~/lib/persistence/db';
import { db, chatId } from '~/lib/persistence/useChatHistory';
import type { ProviderInfo } from '~/types/model';
import { classNames } from '~/utils/classNames';

interface MessagesProps {
  id?: string;
  className?: string;
  isStreaming?: boolean;
  messages?: Array<
    Message & { contentIsParsed?: boolean; originalSource?: string; firstIdeaProvenance?: FirstIdeaProvenance }
  >;
  append?: (message: Message) => void;
  chatMode?: 'discuss' | 'build';
  setChatMode?: (mode: 'discuss' | 'build') => void;
  model?: string;
  provider?: ProviderInfo;
  projectIdeMode?: boolean;
  writeIssues?: ReadonlyMap<string, WriteIssue>;
  refusedReplies?: ReadonlySet<string>;

  /*
   * IDE-mode regenerate/rewind. The standalone chat rewinds via a ?rewindTo=
   * URL param + IndexedDB history, which doesn't exist in the project IDE, so
   * the IDE supplies an in-memory handler that truncates and regenerates.
   */
  onRewindToMessage?: (messageId: string) => void;
  addToolResult: ({ toolCallId, result }: { toolCallId: string; result: any }) => void;

  /*
   * RP-CKPT-02/03 — sous chaque réponse de l'agent dans l'IDE projet, le bloc
   * « Worked for … » / « Checkpoint made … » (FinDeTour). Les points de
   * restauration viennent des instantanés du projet, indexés par message.
   */
  finDeTour?: {
    pointsParMessage: ReadonlyMap<string, PointDeRestauration>;
    language?: string | null;
    onRollback?: (point: PointDeRestauration) => void;
    onChanges?: (point: PointDeRestauration) => void;
  };
}

export const Messages = forwardRef<HTMLDivElement, MessagesProps>(
  (props: MessagesProps, ref: ForwardedRef<HTMLDivElement> | undefined) => {
    const { id, isStreaming = false, messages = [] } = props;
    const location = useLocation();

    const lastVisibleMessageIndex = messages.reduce(
      (last, message, index) =>
        (message.role === 'assistant' || message.role === 'user') && !message.annotations?.includes('hidden')
          ? index
          : last,
      -1,
    );

    /*
     * Ligne dont les actions sont dépliées au toucher. Une seule à la fois :
     * deux barres ouvertes sur un fil long, c'est le bruit qu'on cherchait
     * justement à supprimer.
     */
    const [revealedRowKey, setRevealedRowKey] = useState<string | undefined>(undefined);
    const { i18n } = useTranslation();
    const copy = getChatResidualsCopy(i18n.resolvedLanguage ?? i18n.language);

    const handleRewind = (messageId: string) => {
      /*
       * In the project IDE the conversation lives in useChat state (not the
       * IndexedDB-backed standalone history), so a ?rewindTo= reload is inert.
       * Defer to the IDE-supplied in-memory regenerate handler there.
       */
      if (props.projectIdeMode && props.onRewindToMessage) {
        props.onRewindToMessage(messageId);
        return;
      }

      const searchParams = new URLSearchParams(location.search);
      searchParams.set('rewindTo', messageId);
      window.location.search = searchParams.toString();
    };

    const handleFork = async (messageId: string) => {
      try {
        if (!db || !chatId.get()) {
          toast.error(copy['chatResiduals.messages.persistenceUnavailable']);
          return;
        }

        const urlId = await forkChat(db, chatId.get()!, messageId);
        window.location.href = `/chat/${urlId}`;
      } catch {
        toast.error(copy['chatResiduals.messages.forkFailed']);
      }
    };

    return (
      <div id={id} className={props.className} ref={ref}>
        {messages.length > 0
          ? messages.map((message, index) => {
              const { role, content, id: messageId, annotations, parts } = message;
              const isUserMessage = role === 'user';
              const isFirst = index === 0;
              const isLast = index === lastVisibleMessageIndex;
              const isHidden = annotations?.includes('hidden') || role === 'system';
              const rowKey = messageId ?? `${role}-${index}`;

              if (isHidden) {
                return <Fragment key={rowKey} />;
              }

              /*
               * Révélation des actions sur un écran SANS SURVOL.
               *
               * Elle reposait uniquement sur `:focus-within` : `tabIndex={-1}`
               * rendait la ligne focalisable et le toucher la focalisait. Ce
               * contrat est FRAGILE — il dépend de la façon dont chaque moteur
               * traite le focus d'un conteneur non interactif au toucher, et
               * Safari iOS, l'appareil de référence, ne focalise PAS un `<div
               * tabindex="-1">` sur un simple appui. La barre restait donc
               * invisible là où elle compte le plus, pendant qu'un test
               * Chromium la voyait s'ouvrir.
               *
               * On rend donc l'intention EXPLICITE : l'appui bascule un
               * attribut porté par la ligne, et le style s'accroche dessus.
               * `:focus-within` reste, pour le clavier ; `tabIndex={-1}` reste,
               * pour que le focus programmatique fonctionne toujours.
               */
              const isRevealed = revealedRowKey === rowKey;

              return (
                <div
                  key={rowKey}
                  id={messageId ? `chat-message-${messageId}` : undefined}
                  data-message-id={messageId}
                  data-actions-revealed={isRevealed ? 'true' : undefined}
                  onPointerUp={(event) => {
                    /*
                     * Un appui SUR une commande (copier, régénérer, un lien…)
                     * ne doit pas être détourné en « révéler » : la barre est
                     * déjà ouverte dans ce cas, et l'action doit partir.
                     */
                    if ((event.target as HTMLElement)?.closest?.('button, a, input, textarea, select, summary')) {
                      return;
                    }

                    setRevealedRowKey((current) => (current === rowKey ? undefined : rowKey));
                  }}
                  tabIndex={0}
                  className={classNames('bolt-chat-message-row flex gap-4 py-1 w-full rounded-lg', {
                    'bolt-chat-message-row-user': isUserMessage,
                    'bolt-chat-message-row-assistant': !isUserMessage,
                    'mt-1': !isFirst,
                  })}
                >
                  <div className="grid grid-col-1 w-full">
                    {isUserMessage ? (
                      <UserMessage
                        firstIdeaProvenance={message.firstIdeaProvenance}
                        content={content}
                        parts={parts}
                        messageId={messageId}
                        canEdit={props.projectIdeMode && !isStreaming}
                      />
                    ) : (
                      <AssistantMessage
                        content={content}
                        contentIsParsed={message.contentIsParsed}
                        originalSource={message.originalSource}
                        writeRefused={props.refusedReplies?.has(messageId)}
                        writeIssue={props.writeIssues?.get(messageId)}
                        annotations={message.annotations}
                        messageId={messageId}
                        onRewind={handleRewind}
                        onFork={handleFork}
                        append={props.append}
                        chatMode={props.chatMode}
                        setChatMode={props.setChatMode}
                        model={props.model}
                        provider={props.provider}
                        parts={parts}
                        addToolResult={props.addToolResult}
                        projectIdeMode={props.projectIdeMode}
                        masquerLesPuces={Boolean(props.projectIdeMode)}
                        isStreaming={isStreaming && isLast}
                      />
                    )}
                    {!isUserMessage && props.projectIdeMode && messageId && !(isStreaming && isLast)
                      ? (() => {
                          const point = props.finDeTour?.pointsParMessage.get(messageId) ?? null;

                          const statistiques = fusionnerLesStatistiques(
                            statistiquesDuTour(message),
                            point?.statistiques,
                          );

                          return leBlocAQuelqueChoseAMontrer(statistiques, point) ? (
                            <FinDeTour
                              messageId={messageId}
                              statistiques={statistiques}
                              point={point}
                              language={props.finDeTour?.language}
                              onRollback={props.finDeTour?.onRollback}
                              onChanges={props.finDeTour?.onChanges}
                            />
                          ) : null;
                        })()
                      : null}
                  </div>
                </div>
              );
            })
          : null}
        {/*
          L'agent EN TRAIN D'ÉCRIRE, et non un spinner nu.

          Ce qui existait disait « quelque chose tourne » — centré, gros, hors
          du fil — et restait affiché pendant toute la réponse, y compris quand
          le texte arrivait déjà. Ici c'est une ligne de fil, à la place du
          message à venir, qui s'efface dès que les premiers caractères sont
          lisibles : c'est alors le texte lui-même qui dit que ça avance.
        */}
        {fautIlMontrerLAgentEnEcriture({
          enCours: isStreaming,
          dernierRole: messages.length ? (messages[messages.length - 1].role as 'user' | 'assistant') : undefined,
          caracteresDeLAgent: (() => {
            const dernier = messages[messages.length - 1];

            return dernier && dernier.role === 'assistant'
              ? corpsDuMessage(dernier.content, dernier.parts).trim().length
              : 0;
          })(),
        }) ? (
          <div
            className="bolt-agent-typing"
            role="status"
            aria-live="polite"
            aria-label={copy['chatResiduals.messages.streaming']}
          >
            <span className="bolt-agent-typing-dots" aria-hidden>
              <span />
              <span />
              <span />
            </span>
            <span className="bolt-agent-typing-label">{copy['chatResiduals.messages.streaming']}</span>
          </div>
        ) : null}
      </div>
    );
  },
);

Messages.displayName = 'Messages';
