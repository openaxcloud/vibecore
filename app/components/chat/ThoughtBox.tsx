import { useId, useState, type PropsWithChildren } from 'react';
import { useTranslation } from 'react-i18next';
import { formatChatResidualsCopy, getChatResidualsCopy } from '~/lib/i18n/catalogs/chat-residuals';

// Only public verification counts and reports belong here. Never mount model reasoning, even hidden.
const VerificationDetails = ({ title, children }: PropsWithChildren<{ title: string }>) => {
  const { i18n } = useTranslation();
  const copy = getChatResidualsCopy(i18n.resolvedLanguage ?? i18n.language);
  const [isExpanded, setIsExpanded] = useState(false);
  const contentId = useId();

  return (
    <div className="bolt-assistant-thought-box min-w-0 text-xs">
      <button
        type="button"
        aria-expanded={isExpanded}
        aria-controls={contentId}
        aria-label={formatChatResidualsCopy(
          isExpanded ? copy['chatResiduals.thought.collapseAria'] : copy['chatResiduals.thought.expandAria'],
          { title },
        )}
        onClick={() => setIsExpanded((value) => !value)}
        className="bolt-assistant-thought-header flex min-h-11 w-full min-w-0 items-center gap-2 rounded px-1 text-left text-xs font-medium leading-5 text-bolt-elements-textSecondary outline-none hover:bg-bolt-elements-background-depth-3 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-bolt-elements-focus"
      >
        <span
          className={isExpanded ? 'i-ph:caret-down shrink-0 text-base' : 'i-ph:caret-right shrink-0 text-base'}
          aria-hidden
        />
        <span className="min-w-0 break-words">
          <span>{title}</span>
          {!isExpanded ? (
            <span className="text-bolt-elements-textTertiary"> — {copy['chatResiduals.thought.expandHint']}</span>
          ) : null}
        </span>
      </button>
      <div id={contentId} hidden={!isExpanded} className="pb-2">
        {children}
      </div>
    </div>
  );
};

export default VerificationDetails;
