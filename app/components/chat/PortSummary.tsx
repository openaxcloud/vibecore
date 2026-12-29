import { useTranslation } from 'react-i18next';
import './PortSummary.scss';

interface PortSummaryProps {
  entry: { port?: number; name?: string; type?: string; url?: string; ready?: boolean; error?: unknown };
  primary: boolean;
  visibility?: 'public' | 'private';
}

export function PortSummary({ entry, primary, visibility }: PortSummaryProps) {
  const { t } = useTranslation();
  const address = typeof entry.url === 'string' ? entry.url.trim() : '';
  const name = [entry.name, entry.type].find((value) => typeof value === 'string' && value.trim());
  const starting = !entry.error && entry.ready === false;
  const ready = !entry.error && entry.ready === true;

  return (
    <div className="port-summary">
      <div className="port-heading">
        <strong>{name || t('chat.ports.server')}</strong>
        <code>:{entry.port}</code>
        <span className="port-state" data-state={ready ? 'ready' : starting ? 'starting' : 'unavailable'}>
          {ready
            ? t('chat.copy.ready_75c05337')
            : starting
              ? t('chat.copy.starting_9493af05')
              : t('chat.ports.unavailable')}
        </span>
      </div>
      <div className="port-details">
        {primary && <strong>{t('chat.ports.primary')}</strong>}
        <span>
          {visibility === 'private'
            ? t('chat.ports.private')
            : visibility === 'public'
              ? t('chat.copy.public_61c9b2b1')
              : t('chat.copy.portsVisibilityUnknown')}
        </span>
      </div>
      {address ? <code dir="ltr">{address}</code> : <span>{t('chat.ports.noAddress')}</span>}
      {ready && address && (
        <a
          aria-label={`${t('chat.copy.openPreview_7a3aa872')} · ${entry.port}`}
          href={address}
          target="_blank"
          rel="noreferrer"
        >
          {t('chat.copy.openPreview_7a3aa872')}
          <svg
            aria-hidden="true"
            width="14"
            height="14"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
          >
            <path d="M3 13 13 3M4 3h9v9" />
          </svg>
        </a>
      )}
    </div>
  );
}
