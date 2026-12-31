import type {
  TextUIPart,
  ReasoningUIPart,
  ToolInvocationUIPart,
  SourceUIPart,
  FileUIPart,
  StepStartUIPart,
} from '@ai-sdk/ui-utils';
import { useStore } from '@nanostores/react';
import type { RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { Markdown } from './Markdown';
import { MenuContextuel, useMenuContextuelDeMessage } from './MessageContextMenu';
import { matchesFirstIdea, type FirstIdeaProvenance } from '~/lib/chat/first-idea-provenance';
import {
  formatChatResidualsCopy,
  formatChatResidualsNumber,
  getChatResidualsCopy,
} from '~/lib/i18n/catalogs/chat-residuals';
import { profileStore } from '~/lib/stores/profile';

interface UserMessageProps {
  firstIdeaProvenance?: FirstIdeaProvenance;
  content: string | Array<{ type: string; text?: string; image?: string }>;
  parts:
    | (TextUIPart | ReasoningUIPart | ToolInvocationUIPart | SourceUIPart | FileUIPart | StepStartUIPart)[]
    | undefined;
  messageId?: string;
  canEdit?: boolean;
}

/**
 * Edit-and-resubmit affordance (Cursor/Replit parity). Dispatches a window event
 * that Chat.client handles by truncating to this message and prefilling the
 * composer with `text`, so the user edits it and resends through the normal path.
 */
function EditMessageButton({ messageId, text, onEdit }: { messageId: string; text: string; onEdit: () => void }) {
  const { i18n } = useTranslation();
  const copy = getChatResidualsCopy(i18n.resolvedLanguage ?? i18n.language);

  /*
   * La révélation est portée par la feuille de style
   * (`.bolt-user-message-footer`) : survol sur pointeur fin, toucher sur
   * pointeur grossier. Un test JS du type de pointeur ne survivait pas à un
   * changement d'entrée en cours de session (une souris branchée sur une
   * tablette) et dupliquait une règle que CSS exprime directement.
   */
  return (
    <button
      type="button"
      aria-label={copy['chatResiduals.user.editAria']}
      className="bolt-user-message-edit flex items-center justify-center rounded-md text-bolt-elements-textTertiary outline-none transition-colors hover:bg-bolt-elements-background-depth-2 hover:text-bolt-elements-textPrimary focus-visible:ring-2 focus-visible:ring-bolt-elements-focus"
      onClick={() => {
        if (typeof window === 'undefined') {
          return;
        }

        window.dispatchEvent(new CustomEvent('vibecore:edit-message', { detail: { messageId, text } }));
        onEdit();
      }}
    >
      <span className="i-ph:pencil-simple text-sm" aria-hidden />
      <span className="bolt-message-action-label">{copy['chatResiduals.user.editTooltip']}</span>
    </button>
  );
}

export function editableUserText(rawText: string, messageId?: string, firstIdeaProvenance?: FirstIdeaProvenance) {
  return matchesFirstIdea(firstIdeaProvenance, messageId, rawText)
    ? rawText.slice(firstIdeaProvenance.offset)
    : rawText;
}

// Older transcript responses lack the composer's boundary. Recognize only a
// complete leading IDE header for display and continuation. Never infer an
// edit or conflict-recovery boundary from text.
function legacyAgentText(raw: string) {
  if (!raw.startsWith('<vibecore_agent_request>\n- Mode: ')) {
    return raw;
  }

  const end = '\n</vibecore_agent_request>\n\n';
  const boundary = raw.indexOf(end);

  if (boundary < 0 || !raw.slice(boundary + end.length).trim()) {
    return raw;
  }

  const [, mode, plan, review, ...context] = raw.slice(0, boundary).split('\n');

  if (
    !mode?.includes('. ') ||
    (plan !==
      '- Plan first is enabled: produce a concise, reviewable plan and wait for explicit approval before editing files, running shell commands, deploying, or applying destructive actions.' &&
      plan !==
        '- Plan first is disabled: proceed according to the selected mode, but keep changes scoped and verify them.') ||
    (review !==
      '- Diff review is enforced by the IDE: file edits are captured as patch proposals and must be accepted or rejected by the user before they are applied.' &&
      review !==
        '- No file patch should be produced in this mode unless the user explicitly switches to Edit or Agent.')
  ) {
    return raw;
  }

  if (
    context[0] ===
      '- Do not edit files, run shell commands, or trigger runtime tools unless the user explicitly switches mode.' ||
    context[0] ===
      '- Prioritize architecture, contracts, rollout sequence, risks, and acceptance criteria over code changes.'
  ) {
    context.shift();
  }

  if (context[0]?.startsWith('- User-selected file context: @')) {
    context.shift();
  }

  if (context[0]?.startsWith('- User-selected symbol context: #')) {
    context.shift();
  }

  return context.length ? raw : raw.slice(boundary + end.length);
}

export function displayedUserText(raw: string, id?: string, provenance?: FirstIdeaProvenance) {
  return provenance === undefined ? legacyAgentText(raw) : editableUserText(raw, id, provenance);
}

export function UserMessage({ content, parts, messageId, canEdit, firstIdeaProvenance }: UserMessageProps) {
  const { i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language;
  const copy = getChatResidualsCopy(language);
  const profile = useStore(profileStore);

  // Extract images from parts - look for file parts with image mime types
  const images =
    parts?.filter(
      (part): part is FileUIPart => part.type === 'file' && 'mimeType' in part && part.mimeType.startsWith('image/'),
    ) || [];

  /*
   * Appelé avant tout retour conditionnel : ce composant a deux branches de
   * rendu, et un hook appelé dans une seule d'entre elles casserait l'ordre des
   * hooks au premier message contenant une image.
   */
  const rawText = Array.isArray(content) ? content.find((item) => item.type === 'text')?.text || '' : content;

  const textContent = editableUserText(rawText, messageId, firstIdeaProvenance);

  const visibleText = firstIdeaProvenance === undefined ? legacyAgentText(rawText) : textContent;
  const editable = Boolean(canEdit && messageId && textContent);
  const menuContextuel = useMenuContextuelDeMessage(messageId ? `user:${messageId}` : undefined, editable);

  if (Array.isArray(content)) {
    return (
      <div
        className="bolt-user-message overflow-hidden flex flex-col gap-3 items-center "
        ref={menuContextuel.ancre as RefObject<HTMLDivElement>}
        onKeyDown={menuContextuel.onKeyDown}
        data-menu-contextuel={editable ? 'true' : undefined}
        {...menuContextuel.gestes}
      >
        <div className="flex flex-row items-start justify-center overflow-hidden shrink-0 self-start">
          {profile?.avatar || profile?.username ? (
            <div className="flex items-end gap-2">
              {profile?.avatar ? (
                <img
                  src={profile.avatar}
                  alt={profile?.username || copy['chatResiduals.user.avatarAlt']}
                  className="w-[25px] h-[25px] object-cover rounded-full"
                  loading="eager"
                  decoding="sync"
                />
              ) : (
                <div className="i-ph:user-fill text-[var(--vc-action-primary)] text-2xl" />
              )}
              <span className="text-bolt-elements-textPrimary text-sm">
                {profile?.username ? profile.username : ''}
              </span>
            </div>
          ) : (
            <div className="i-ph:user-fill text-[var(--vc-action-primary)] text-2xl" />
          )}
        </div>
        <div className="group bolt-user-message-bubble flex flex-col gap-3 bg-[color-mix(in_srgb,var(--vc-action-primary)_10%,transparent)] backdrop-blur-sm px-3 py-2 w-auto rounded-lg [margin-inline-end:auto]">
          {textContent && <Markdown>{visibleText}</Markdown>}
          {images.map((item, index) => (
            <img
              key={index}
              src={`data:${item.mimeType};base64,${item.data}`}
              alt={formatChatResidualsCopy(copy['chatResiduals.user.imageAlt'], {
                count: formatChatResidualsNumber(index + 1, language),
              })}
              className="max-w-full h-auto rounded-lg"
              style={{ maxHeight: '512px', objectFit: 'contain' }}
            />
          ))}
        </div>
        {canEdit && messageId && textContent ? (
          <MenuContextuel
            ouvert={menuContextuel.ouvert}
            position={menuContextuel.position}
            fermer={menuContextuel.fermer}
            etiquette={copy['chatResiduals.user.editAria']}
          >
            <EditMessageButton messageId={messageId} text={textContent} onEdit={menuContextuel.fermer} />
          </MenuContextuel>
        ) : null}
      </div>
    );
  }

  return (
    <div
      className="group bolt-user-message flex flex-col items-end"
      ref={menuContextuel.ancre as RefObject<HTMLDivElement>}
      onKeyDown={menuContextuel.onKeyDown}
      data-menu-contextuel={editable ? 'true' : undefined}
      {...menuContextuel.gestes}
    >
      <div className="bolt-user-message-bubble flex w-auto flex-col rounded-lg bg-[color-mix(in_srgb,var(--vc-action-primary)_10%,transparent)] px-3 py-2 backdrop-blur-sm [margin-inline-start:auto]">
        {/*
          La rangée d'images n'est montée QUE s'il y a des images.

          Rendue systématiquement, elle réservait sa marge basse — mesuré 7px
          sous CHAQUE message de l'utilisateur, pour un conteneur vide. Sur un
          fil de douze messages c'est une ligne de texte entière perdue en
          blanc, et c'est exactement la plainte d'Avi : « pourquoi perdre tant
          de place dans les bubbles ».
        */}
        {images.length > 0 ? (
          <div className="bolt-user-message-images flex gap-3 mb-2">
            {images.map((item, index) => (
              <div
                key={index}
                className="relative flex rounded-lg border border-bolt-elements-borderColor overflow-hidden"
              >
                <div className="h-16 w-16 bg-transparent outline-none">
                  <img
                    src={`data:${item.mimeType};base64,${item.data}`}
                    alt={formatChatResidualsCopy(copy['chatResiduals.user.imageAlt'], {
                      count: formatChatResidualsNumber(index + 1, language),
                    })}
                    className="h-full w-full rounded-lg"
                    style={{ objectFit: 'fill' }}
                  />
                </div>
              </div>
            ))}
          </div>
        ) : null}
        <Markdown>{visibleText}</Markdown>
      </div>
      {/*
        « Modifier et renvoyer » occupait une rangée ENTIÈRE dans la bulle, et sur
        écran tactile elle était rendue en permanence : une bulle d'une ligne
        mesurait 102 px. L'action sort de la bulle et rejoint le même traitement
        que celles de l'agent — discrète, révélée au survol ou au toucher.
      */}
      {canEdit && messageId && textContent ? (
        <MenuContextuel
          ouvert={menuContextuel.ouvert}
          position={menuContextuel.position}
          fermer={menuContextuel.fermer}
          etiquette={copy['chatResiduals.user.editAria']}
        >
          <EditMessageButton messageId={messageId} text={textContent} onEdit={menuContextuel.fermer} />
        </MenuContextuel>
      ) : null}
    </div>
  );
}
