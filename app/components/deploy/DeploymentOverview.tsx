import { Check, Copy, Globe, QrCode } from 'lucide-react';
import qrcode from 'qrcode-generator';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import styles from './DeploymentOverview.module.scss';
import { getDeploymentType } from './deployment-types';
import { classNames } from '~/utils/classNames';

export interface OverviewDeployment {
  status: string;
  environment?: string;
  url?: string;
  customDomain?: string;
  framework?: string;
  createdAt?: string;
  finishedAt?: string;
}

/**
 * Replit "Production" overview: label→value rows (Status / Visibility / Domain
 * with copy + QR / Type + resources / Database). Measured from Replit — 14px
 * labels+values, blue action accent (`--vc-ide-accent-action`), dark surfaces kept. Read-only; the
 * deploy actions live in the wizard. `deploymentType` is the selected tier so the
 * Type row shows the right resource summary.
 */
export function DeploymentOverview({
  deployment,
  deploymentTypeId = 'static',
  databaseConnected = false,
  usageHref = '/usage',
  onManage,
  onBuyDomain,
  onManageDatabase,
}: {
  deployment?: OverviewDeployment;
  deploymentTypeId?: string;

  /** Whether a production database is attached (drives the Database row state). */
  databaseConnected?: boolean;

  /** Link target for "See all usage". */
  usageHref?: string;

  /** Switch to the Manage view (Type → Manage). */
  onManage?: () => void;

  /** Switch to the Domains view ("Buy a new domain"). */
  onBuyDomain?: () => void;

  /** Open database management. */
  onManageDatabase?: () => void;
}) {
  const { t, i18n } = useTranslation();

  if (!deployment) {
    return (
      <div className="rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 px-4 py-10 text-center">
        <Globe className="mx-auto h-7 w-7 text-bolt-elements-textTertiary" aria-hidden />
        <p className="mt-3 text-sm font-medium text-bolt-elements-textPrimary">
          {t('idePanels.deployment.emptyTitle')}
        </p>
        <p className="mt-1 text-xs text-bolt-elements-textSecondary">{t('idePanels.deployment.emptyBody')}</p>
      </div>
    );
  }

  const ready = deployment.status === 'READY';
  const type = getDeploymentType(deploymentTypeId);

  const resourceDetail = deploymentTypeResource(deploymentTypeId, t);
  const status = deploymentStatus(deployment.status, t);
  const environment = deploymentEnvironment(deployment.environment, t);
  const finishedAt = formatDeploymentTime(deployment.finishedAt, i18n.resolvedLanguage ?? i18n.language);

  return (
    <dl className="grid gap-px overflow-hidden rounded-md border border-bolt-elements-borderColor bg-bolt-elements-borderColor">
      <Row label={t('idePanels.deployment.status')}>
        <span className="inline-flex items-center gap-2">
          <span className={classNames('h-2 w-2 rounded-full', ready ? 'bg-green-500' : 'bg-yellow-500')} aria-hidden />
          <span className="font-medium text-bolt-elements-textPrimary">{status}</span>
          {finishedAt ? <span className="text-bolt-elements-textTertiary">· {finishedAt}</span> : null}
        </span>
      </Row>
      <Row label={t('idePanels.deployment.visibility')}>
        <span className="inline-flex items-center gap-1.5">
          <Globe className="h-3.5 w-3.5 text-bolt-elements-textTertiary" aria-hidden />
          {t('idePanels.deployment.public')}
        </span>
      </Row>
      <Row label={t('idePanels.deployment.domain')}>
        <div className="flex flex-col gap-2">
          {deployment.url ? (
            <DomainValue url={deployment.url} />
          ) : (
            <span className="text-bolt-elements-textTertiary">{t('idePanels.deployment.pending')}</span>
          )}
          {deployment.customDomain ? <DomainValue url={`https://${deployment.customDomain}`} /> : null}
          <button type="button" onClick={onBuyDomain} className="inline-flex w-fit items-center gap-1.5 text-[13px]">
            <span className="text-[var(--vc-ide-accent-action)] hover:underline">
              {t('idePanels.deployment.buyDomain')}
            </span>
            <span className="rounded bg-bolt-elements-background-depth-3 px-1.5 py-0.5 text-[11px] uppercase tracking-wide text-bolt-elements-textTertiary">
              {t('idePanels.deployment.beta')}
            </span>
          </button>
        </div>
      </Row>
      <Row label={t('idePanels.deployment.type')}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span>
            <span className="font-medium text-bolt-elements-textPrimary">
              {deploymentTypeName(type?.id ?? deploymentTypeId, t)}
            </span>
            {resourceDetail ? <span className="text-bolt-elements-textTertiary"> · {resourceDetail}</span> : null}
          </span>
          <button
            type="button"
            onClick={onManage}
            className="text-[13px] text-[var(--vc-ide-accent-action)] hover:underline"
          >
            {t('idePanels.deployment.manage')}
          </button>
          <a
            href={usageHref}
            className="text-[13px] text-bolt-elements-textTertiary hover:text-bolt-elements-textPrimary hover:underline"
          >
            {t('idePanels.deployment.seeUsage')}
          </a>
        </div>
      </Row>
      <Row label={t('idePanels.deployment.database')}>
        <div className="flex flex-col gap-1">
          <span className="inline-flex items-center gap-2">
            <span
              className={classNames(
                'h-2 w-2 rounded-full',
                databaseConnected ? 'bg-green-500' : 'bg-bolt-elements-textTertiary',
              )}
              aria-hidden
            />
            <span className="text-bolt-elements-textPrimary">
              {databaseConnected
                ? t('idePanels.deployment.databaseConnected')
                : t('idePanels.deployment.databaseDisconnected')}
            </span>
            <button
              type="button"
              onClick={onManageDatabase}
              className="text-[13px] text-[var(--vc-ide-accent-action)] hover:underline"
            >
              {t('idePanels.deployment.manage')}
            </button>
          </span>
          <span className="text-[12px] text-bolt-elements-textTertiary">
            {databaseConnected
              ? t('idePanels.deployment.databaseConnectedBody')
              : t('idePanels.deployment.databaseDisconnectedBody')}
          </span>
        </div>
      </Row>
      <Row label={t('idePanels.deployment.environment')}>
        <span className="capitalize">{environment}</span>
      </Row>
    </dl>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-1 bg-bolt-elements-background-depth-2 px-4 py-2.5 text-[14px] sm:grid-cols-[120px_minmax(0,1fr)] sm:gap-3">
      <dt className="text-bolt-elements-textSecondary">{label}</dt>
      <dd className="min-w-0 text-bolt-elements-textPrimary">{children}</dd>
    </div>
  );
}

export function DomainValue({ url, copyLabel }: { url: string; copyLabel?: string }) {
  const { t } = useTranslation();
  const [feedback, setFeedback] = useState<{ url: string; status: 'copied' | 'failed' }>();
  const copied = feedback?.url === url && feedback.status === 'copied';
  const copyFailed = feedback?.url === url && feedback.status === 'failed';
  const [showQr, setShowQr] = useState(false);
  const copyAttempt = useRef(0);
  const displayedUrl = useRef(url);
  const feedbackTimer = useRef<ReturnType<typeof setTimeout>>();
  displayedUrl.current = url;

  useEffect(() => {
    setFeedback(undefined);

    return () => {
      copyAttempt.current += 1;
      clearTimeout(feedbackTimer.current);
    };
  }, [url]);

  const copy = async () => {
    const attempt = ++copyAttempt.current;
    clearTimeout(feedbackTimer.current);
    setFeedback(undefined);

    try {
      if (!navigator.clipboard?.writeText) {
        setFeedback({ url, status: 'failed' });
        return;
      }

      await navigator.clipboard.writeText(url);

      if (attempt !== copyAttempt.current || displayedUrl.current !== url) {
        return;
      }

      setFeedback({ url, status: 'copied' });
      feedbackTimer.current = setTimeout(() => setFeedback(undefined), 1500);
    } catch {
      if (attempt === copyAttempt.current && displayedUrl.current === url) {
        setFeedback({ url, status: 'failed' });
      }
    }
  };

  const qrImage = useMemo(() => {
    if (!showQr) {
      return undefined;
    }

    const code = qrcode(0, 'M');

    // The encoder's byte mode accepts a binary string. Preserve non-ASCII URLs as UTF-8.
    code.addData(Array.from(new TextEncoder().encode(url), (byte) => String.fromCharCode(byte)).join(''));
    code.make();

    // Integer-sized modules and the encoder's four-module quiet zone survive resizing.
    return code.createDataURL(4);
  }, [showQr, url]);

  return (
    <div className="flex flex-col gap-1">
      <span className={styles.urlActions}>
        <a href={url} target="_blank" rel="noreferrer" className="text-[var(--vc-ide-accent-action)] hover:underline">
          {url}
        </a>
        <button
          type="button"
          onClick={copy}
          title={copyLabel ?? (copied ? t('idePanels.deployment.urlCopied') : t('idePanels.deployment.copyUrl'))}
          aria-label={copyLabel ?? (copied ? t('idePanels.deployment.urlCopied') : t('idePanels.deployment.copyUrl'))}
          className="inline-flex h-11 min-h-[44px] w-11 min-w-[44px] shrink-0 items-center justify-center rounded text-bolt-elements-textTertiary hover:bg-bolt-elements-background-depth-3 hover:text-bolt-elements-textPrimary"
        >
          {copied ? <Check className="h-3.5 w-3.5" aria-hidden /> : <Copy className="h-3.5 w-3.5" aria-hidden />}
        </button>
        <button
          type="button"
          onClick={() => setShowQr((value) => !value)}
          aria-pressed={showQr}
          title={showQr ? t('idePanels.deployment.hideQr') : t('idePanels.deployment.showQr')}
          aria-label={showQr ? t('idePanels.deployment.hideQr') : t('idePanels.deployment.showQr')}
          className="inline-flex h-11 min-h-[44px] w-11 min-w-[44px] shrink-0 items-center justify-center rounded text-bolt-elements-textTertiary hover:bg-bolt-elements-background-depth-3 hover:text-bolt-elements-textPrimary"
        >
          <QrCode className="h-3.5 w-3.5" aria-hidden />
        </button>
      </span>
      <span role="status" className="text-xs text-bolt-elements-textSecondary">
        {copyFailed ? t('idePanels.deployment.copyFailed') : copied ? t('idePanels.deployment.urlCopied') : ''}
      </span>
      {copyFailed ? (
        <input
          aria-label={t('idePanels.deployment.copyUrl')}
          readOnly
          value={url}
          onFocus={(event) => event.currentTarget.select()}
          onPointerDown={(event) => {
            if (event.button !== 0) {
              return;
            }

            // Place focus without letting WebKit collapse the selection to a caret.
            event.preventDefault();

            const field = event.currentTarget;
            field.focus();
            field.setSelectionRange(0, field.value.length);
          }}
          className="min-w-0 w-full rounded border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 px-2 py-2 text-sm text-bolt-elements-textPrimary"
        />
      ) : null}
      {qrImage ? <img className={styles.qrImage} src={qrImage} alt={url} /> : null}
    </div>
  );
}

type Translate = (key: string, options?: Record<string, unknown>) => string;

function deploymentStatus(status: string, t: Translate): string {
  const keyByStatus: Record<string, string> = {
    READY: 'idePanels.deployment.statusReady',
    BUILDING: 'idePanels.deployment.statusBuilding',
    QUEUED: 'idePanels.deployment.statusQueued',
    PENDING: 'idePanels.deployment.statusPending',
    ERROR: 'idePanels.deployment.statusError',
    FAILED: 'idePanels.deployment.statusError',
    CANCELED: 'idePanels.deployment.statusCanceled',
    CANCELLED: 'idePanels.deployment.statusCanceled',
  };

  return t(keyByStatus[status.toUpperCase()] ?? 'idePanels.common.unavailable');
}

function deploymentEnvironment(environment: string | undefined, t: Translate): string {
  const keyByEnvironment: Record<string, string> = {
    preview: 'idePanels.deployment.environmentPreview',
    production: 'idePanels.deployment.environmentProduction',
    development: 'idePanels.deployment.environmentDevelopment',
    staging: 'idePanels.deployment.environmentStaging',
  };

  return t(keyByEnvironment[environment?.toLowerCase() ?? 'preview'] ?? 'idePanels.common.unavailable');
}

function deploymentTypeName(typeId: string, t: Translate): string {
  const keyByType: Record<string, string> = {
    static: 'idePanels.deployment.typeStatic',
    autoscale: 'idePanels.deployment.typeAutoscale',
    'reserved-vm': 'idePanels.deployment.typeReservedVm',
    scheduled: 'idePanels.deployment.typeScheduled',
  };

  return t(keyByType[typeId] ?? 'idePanels.common.unavailable');
}

function deploymentTypeResource(typeId: string, t: Translate): string | undefined {
  const keyByType: Record<string, string> = {
    static: 'idePanels.deployment.staticResources',
    autoscale: 'idePanels.deployment.autoscaleResources',
    'reserved-vm': 'idePanels.deployment.reservedVmResources',
    scheduled: 'idePanels.deployment.scheduledResources',
  };

  const key = keyByType[typeId];

  return key ? t(key) : undefined;
}

function formatDeploymentTime(value: string | undefined, language: string): string | undefined {
  if (!value) {
    return undefined;
  }

  const date = new Date(value);

  if (!Number.isFinite(date.getTime())) {
    return undefined;
  }

  return new Intl.DateTimeFormat(language.startsWith('fr') ? 'fr-FR' : 'en-GB', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}
