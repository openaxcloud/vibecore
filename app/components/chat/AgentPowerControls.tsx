import { CATALOGUE_INTEGRE } from '@vibecore/billing/src/catalogue-integre';
import type { SondeFournisseur } from '@vibecore/billing/src/disponibilite-des-modeles';
import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';

import { useAgentMenu } from './ComposerAgentMenus';
import { ExplicitProjectBudget } from './ExplicitProjectBudget';
import { FeuilleDesModes } from './FeuilleDesModes';
import { appliquerChoix, ecrireChoix, lireChoix, type ChoixParMode } from './choix-de-modele';
import type { ChoixDuMode } from './feuille-des-modes';
import { cibleFeuilleMobile } from './feuille-mobile';
import { formatChatControlsCopy, formatChatControlsCost, getChatControlsCopy } from '~/lib/i18n/catalogs/chat-controls';
import { classNames } from '~/utils/classNames';

export type AgentBuildTier = 'lite' | 'power' | 'max';

export interface AgentPowerControlsValue {
  /** High effort: escalate genuinely hard tasks to a more capable model. */
  highEffort: boolean;

  /** Legacy wire name kept in sync with highEffort (server accepts both). */
  highPowerModel: boolean;

  /** Legacy field — no longer surfaced in the UI, always sent as-is. */
  extendedThinking: boolean;
  turboMode: boolean;
  buildTier: AgentBuildTier;
}

/** Plan/org availability of modes + switches (from /api/agent-routing). */
export interface AgentModeAvailability {
  modes?: Array<{ mode: AgentBuildTier; available: boolean; reason?: string }>;
  highEffort?: { available: boolean };
  turbo?: { available: boolean; planAllowed?: boolean; orgEnabled?: boolean };
}

export interface AgentPowerControlsProps {
  value: AgentPowerControlsValue;
  onChange: (next: AgentPowerControlsValue) => void;

  /** Optional live cost estimate in USD cents (proof-of-work preview). */
  estimatedCents?: number;
  projectId?: string;
  disabled?: boolean;

  /**
   * Mode/switch availability for the caller's plan+org. The server enforces
   * the gate authoritatively regardless; this only drives the locked UI.
   */
  availability?: AgentModeAvailability;
  saveNotice?: React.ReactNode;
  noticeTarget?: HTMLElement | null;

  /** Invoked when the user clicks the upgrade CTA shown while premium is locked. */
  onUpgrade?: () => void;

  /**
   * Disponibilité réelle des fournisseurs, telle que sondée. Vide = jamais
   * sondé, ce qui n'est PAS « indisponible » : un modèle sans sonde reste
   * choisissable, sinon une sonde absente couperait le catalogue entier.
   */
  sondes?: SondeFournisseur[];
  className?: string;

  /**
   * `full` keeps the three-part row (segmented + Advanced + cost) used by the
   * standalone composer. `compact` collapses the whole thing to ONE discreet
   * label in the composer's single control row; the segmented control, the
   * switches, the Plan-first toggle and the cost estimate all move inside the
   * popover. At 390 the full row wrapped onto three lines and, with the field
   * and the action row, ate ~40% of the panel.
   */
  variant?: 'full' | 'compact';

  /**
   * Plan-first toggle, hosted inside the popover in `compact` so it no longer
   * occupies a row of its own. Omitted entirely when the caller has no
   * plan-first pipeline wired.
   */
  planFirst?: {
    enabled: boolean;
    onChange: (next: boolean) => void;
    label: string;
    title: string;
  };
}

/*
 * The three MODES — the only choice a user ever makes. No model name appears
 * anywhere in this component, ever: a mode is a promise (speed/depth/cost),
 * the platform decides how to keep it.
 */
const BUILD_TIER_IDS: AgentBuildTier[] = ['lite', 'power', 'max'];

/**
 * Agent mode controls (AGM): a segmented Lite / Economy / Power control —
 * always visible in the IDE composer, never before project creation — plus an
 * "Advanced" popover with the two switches (High effort, Turbo). ⌘⇧I cycles
 * through the available modes. Controlled component; the parent persists the
 * value per USER (never per project).
 */
export function AgentPowerControls({
  value,
  onChange,
  estimatedCents,
  projectId,
  disabled,
  availability,
  saveNotice,
  noticeTarget,
  onUpgrade,
  className,
  variant = 'full',
  planFirst,
  sondes,
}: AgentPowerControlsProps) {
  const { i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language;
  const copy = getChatControlsCopy(language);

  const buildTiers: Array<{ id: AgentBuildTier; label: string; hint: string }> = [
    {
      id: 'lite',
      label: copy['chatControls.power.tier.lite'],
      hint: copy['chatControls.power.tier.liteHint'],
    },
    {
      id: 'power',
      label: copy['chatControls.power.tier.power'],
      hint: copy['chatControls.power.tier.powerHint'],
    },
    {
      id: 'max',
      label: copy['chatControls.power.tier.max'],
      hint: copy['chatControls.power.tier.maxHint'],
    },
  ];

  const [advancedOpen, setAdvancedOpen] = useAgentMenu('power');
  const advancedTriggerRef = useRef<HTMLButtonElement>(null);

  /*
   * Ancre du panneau sur BUREAU. Sur téléphone la feuille part à la racine du
   * gabarit mobile et une règle CSS la pose en `fixed` ; sur bureau elle restait
   * ancrée à son déclencheur, DANS `.bolt-chatbox-toolbar-primary` qui porte
   * `overflow: hidden`. Mesuré le 2026-09-22 à 1440×900 : le panneau existait,
   * 216×448, `opacity: 1`, `visibility: visible` — et `elementFromPoint` en son
   * centre rendait un noeud du fil, parce que l'ancêtre le ROGNAIT. Invisible,
   * donc inutilisable : plus aucun changement de mode possible sur bureau.
   *
   * Le remède est le même que sur téléphone — sortir de la chaîne d'ancêtres —
   * mais sans gabarit mobile où atterrir : on porte à `document.body` et on
   * replace le panneau au-dessus de son déclencheur.
   */
  const [ancre, setAncre] = useState<{ left: number; bottom: number } | null>(null);

  /*
   * Le modèle choisi par mode. Persisté ET diffusé (voir choix-de-modele.ts) :
   * la requête part d'un autre composant, et sans la diffusion le réglage
   * serait décoratif — le défaut qu'on a déjà payé sur les interrupteurs.
   */
  const [choixParMode, setChoixParMode] = useState<ChoixParMode>(() => lireChoix());

  const choisirModele = (mode: AgentBuildTier, choix: ChoixDuMode) => {
    if (disabled) {
      return;
    }

    setChoixParMode(ecrireChoix(appliquerChoix(choixParMode, mode, choix)));
  };

  const rootRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const hintId = useId();

  const modeAvailable = (mode: AgentBuildTier): boolean => {
    if (!availability?.modes) {
      return true;
    }

    return availability.modes.find((entry) => entry.mode === mode)?.available ?? true;
  };

  const highEffortAvailable = availability?.highEffort ? availability.highEffort.available : true;
  const turboAvailable = availability?.turbo ? availability.turbo.available : true;

  const selectMode = (mode: AgentBuildTier) => {
    if (disabled || !modeAvailable(mode)) {
      return;
    }

    onChange({
      ...value,
      buildTier: mode,

      // High effort never survives into Lite; Turbo only exists in Power.
      highEffort: mode === 'lite' ? false : value.highEffort,
      highPowerModel: mode === 'lite' ? false : value.highEffort,
      turboMode: mode === 'max' ? value.turboMode : false,
    });
  };

  const setHighEffort = (next: boolean) => {
    if (disabled || value.buildTier === 'lite' || !highEffortAvailable) {
      return;
    }

    onChange({ ...value, highEffort: next, highPowerModel: next });
  };

  const setTurbo = (next: boolean) => {
    if (disabled || value.buildTier !== 'max' || !turboAvailable) {
      return;
    }

    onChange({ ...value, turboMode: next });
  };

  // ⌘⇧I (Ctrl+Shift+I outside macOS) cycles through the available modes.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || !event.shiftKey || event.key.toLowerCase() !== 'i') {
        return;
      }

      event.preventDefault();

      const order = BUILD_TIER_IDS.filter((mode) => modeAvailable(mode));

      if (order.length === 0) {
        return;
      }

      const currentIndex = order.indexOf(value.buildTier);
      selectMode(order[(currentIndex + 1) % order.length]);
    };

    document.addEventListener('keydown', onKeyDown);

    return () => document.removeEventListener('keydown', onKeyDown);
  });

  useEffect(() => {
    if (!advancedOpen || typeof window === 'undefined') {
      setAncre(null);
      return undefined;
    }

    const mesurer = () => {
      const socle = rootRef.current;

      if (!socle || cibleFeuilleMobile(document)) {
        setAncre(null);
        return;
      }

      const r = socle.getBoundingClientRect();
      setAncre({ left: Math.round(r.left), bottom: Math.round(window.innerHeight - r.top + 8) });
    };

    mesurer();
    window.addEventListener('resize', mesurer);
    window.addEventListener('scroll', mesurer, true);

    return () => {
      window.removeEventListener('resize', mesurer);
      window.removeEventListener('scroll', mesurer, true);
    };
  }, [advancedOpen]);

  // Close the Advanced popover on outside pointer / Escape.
  useEffect(() => {
    if (!advancedOpen) {
      return undefined;
    }

    const onPointerDown = (event: PointerEvent) => {
      const cible = event.target as Node;

      /*
       * Le panneau peut vivre hors de la racine (portail mobile) : un appui
       * dedans n'est pas « dehors ».
       *
       * Le SECOND panneau de bureau non plus. Il est porté à `document.body`,
       * donc il n'est contenu ni par la racine ni par le panneau — et son
       * chevron de retour refermait tout au lieu de revenir aux modes. Mesuré
       * en production le 2026-09-23 sur `9ff46376ac` : après le clic,
       * `modes=0 second=0`, alors que sur téléphone le même geste rendait
       * `modes=3`.
       */
      if (
        rootRef.current?.contains(cible) ||
        panelRef.current?.contains(cible) ||
        (cible instanceof Element
          ? cible.closest('[data-testid="feuille-second-panneau"]')
          : (cible.parentElement ?? null)?.closest('[data-testid="feuille-second-panneau"]'))
      ) {
        return;
      }

      setAdvancedOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault();
        event.stopPropagation();
        setAdvancedOpen(false);
        advancedTriggerRef.current?.focus();
      }
    };

    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);

    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [advancedOpen, setAdvancedOpen]);

  const activeTier = buildTiers.find((tier) => tier.id === value.buildTier) ?? buildTiers[1];
  const activeSwitches = (value.highEffort ? 1 : 0) + (value.turboMode ? 1 : 0);

  const compact = variant === 'compact';

  const segmentedControl = (
    <div
      role="radiogroup"
      aria-label={copy['chatControls.power.groupAria']}
      aria-describedby={hintId}
      title={value.buildTier === 'lite' ? copy['chatControls.power.liteGuardrail'] : activeTier.hint}
      data-testid="agent-mode-segmented"
      className="inline-grid max-w-full grid-cols-3 items-stretch rounded-lg border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 p-0.5"
    >
      {buildTiers.map((tier) => {
        const active = value.buildTier === tier.id;
        const available = modeAvailable(tier.id);

        return (
          <button
            key={tier.id}
            type="button"
            role="radio"
            aria-checked={active}
            disabled={disabled || !available}
            onClick={() => selectMode(tier.id)}
            title={
              available
                ? formatChatControlsCopy(copy['chatControls.power.availableTitle'], {
                    label: tier.label,
                    hint: tier.hint,
                  })
                : formatChatControlsCopy(copy['chatControls.power.unavailableTitle'], { label: tier.label })
            }
            data-testid={`agent-mode-${tier.id}`}
            className={classNames(
              'min-h-7 min-w-0 truncate rounded-md px-1.5 py-0.5 text-[11px] font-medium leading-tight transition-colors sm:px-2 sm:text-xs',
              'disabled:cursor-not-allowed disabled:opacity-50',
              active ? 'text-white' : 'text-bolt-elements-textSecondary hover:text-bolt-elements-textPrimary',
            )}
            style={active ? { background: 'var(--vc-ide-accent-action)' } : undefined}
          >
            {tier.label}
            {!available ? <span className="i-ph:lock ml-1 inline-block align-middle text-xs" aria-hidden /> : null}
          </button>
        );
      })}
    </div>
  );

  const advancedTrigger = (
    <button
      type="button"
      disabled={disabled}
      aria-haspopup="dialog"
      aria-expanded={advancedOpen}
      aria-controls={panelId}
      onClick={() => setAdvancedOpen((prev) => !prev)}
      title={copy['chatControls.power.advancedTitle']}
      data-testid="agent-mode-advanced"
      ref={advancedTriggerRef}
      className={classNames(
        'inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors',
        'disabled:cursor-not-allowed disabled:opacity-50',
        advancedOpen || activeSwitches > 0
          ? 'border-transparent text-white'
          : 'border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 text-bolt-elements-textSecondary hover:text-bolt-elements-textPrimary',
      )}
      style={advancedOpen || activeSwitches > 0 ? { background: 'var(--vc-ide-accent-action)' } : undefined}
    >
      <span className="i-ph:sliders-horizontal text-sm" aria-hidden />
      <span>{copy['chatControls.power.advanced']}</span>
      {activeSwitches > 0 ? (
        <span className="rounded-full bg-white/25 px-1.5 text-[10px] font-semibold leading-4">+{activeSwitches}</span>
      ) : null}
      <span className="i-ph:caret-down text-xs" aria-hidden />
    </button>
  );

  const costChip = (
    <span
      className="inline-flex h-8 items-center gap-1 self-center rounded-lg bg-bolt-elements-background-depth-2 px-2.5 text-xs font-semibold text-bolt-elements-textPrimary"
      title={copy['chatControls.power.estimatedTitle']}
    >
      <span className="i-ph:sparkle text-sm" style={{ color: 'var(--vc-ide-accent-action)' }} aria-hidden />
      {formatChatControlsCost(estimatedCents, language)}
    </span>
  );

  const planFirstToggle = planFirst ? (
    <button
      type="button"
      className={classNames('bolt-chatbox-plan-toggle', { 'is-active': planFirst.enabled })}
      aria-pressed={planFirst.enabled}
      disabled={disabled}
      title={planFirst.title}
      onClick={() => planFirst.onChange(!planFirst.enabled)}
    >
      <span className="i-ph:list-checks bolt-chatbox-plan-toggle-icon" aria-hidden />
      <span className="bolt-chatbox-plan-toggle-label">{planFirst.label}</span>
    </button>
  ) : null;

  const compactTrigger = (
    <button
      type="button"
      disabled={disabled}
      aria-haspopup="dialog"
      aria-expanded={advancedOpen}
      aria-controls={panelId}
      aria-describedby={hintId}
      onClick={() => setAdvancedOpen((prev) => !prev)}
      title={copy['chatControls.power.advancedTitle']}
      aria-label={formatChatControlsCopy(copy['chatControls.power.compactAria'], { mode: activeTier.label })}
      data-testid="agent-mode-advanced"
      ref={advancedTriggerRef}
      className={classNames('bolt-composer-chip', { 'is-open': advancedOpen })}
    >
      <span className="bolt-composer-chip-label">{activeTier.label}</span>
      {activeSwitches > 0 ? <span className="bolt-composer-chip-badge">+{activeSwitches}</span> : null}
      <span className="i-ph:caret-up bolt-composer-chip-caret" aria-hidden />
    </button>
  );

  /*
   * Les réglages avancés — les deux interrupteurs et la relance d'offre. Ils
   * sont extraits du dialogue parce qu'ils vivent désormais à DEUX endroits :
   * la feuille des modes les montre sur son écran « avancé », le panneau de
   * bureau les garde à plat. Le même JSX, pas deux copies qui divergeront.
   */
  const reglagesAvances = (
    <>
      <div className="flex flex-col gap-0.5">
        {/* High effort — Economy and Power only, never Lite. */}
        <button
          type="button"
          role="switch"
          aria-checked={value.highEffort && value.buildTier !== 'lite'}
          disabled={disabled || value.buildTier === 'lite' || !highEffortAvailable}
          onClick={() => setHighEffort(!value.highEffort)}
          data-testid="agent-switch-high-effort"
          title={
            value.buildTier === 'lite'
              ? copy['chatControls.power.highEffortLite']
              : highEffortAvailable
                ? copy['chatControls.power.highEffortAvailable']
                : copy['chatControls.power.highEffortPaid']
          }
          className={classNames(
            'flex items-center justify-between rounded-lg px-2 py-1.5 text-left text-xs transition-colors disabled:cursor-not-allowed',
            value.buildTier === 'lite' || !highEffortAvailable
              ? 'opacity-60'
              : 'hover:bg-bolt-elements-background-depth-2 disabled:opacity-50',
            value.highEffort ? 'text-bolt-elements-textPrimary' : 'text-bolt-elements-textSecondary',
          )}
        >
          <span className="flex flex-col">
            <span className="flex items-center gap-2 font-medium">
              <span
                className="i-ph:lightning text-sm"
                style={value.highEffort ? { color: 'var(--vc-ide-accent-action)' } : undefined}
                aria-hidden
              />
              {copy['chatControls.power.highEffort']}
            </span>
            <span className="pl-5 text-[10px] text-bolt-elements-textSecondary">
              {copy['chatControls.power.highEffortDescription']}
            </span>
          </span>
          {!highEffortAvailable && value.buildTier !== 'lite' ? (
            <span className="shrink-0 rounded-full border border-bolt-elements-borderColor px-1.5 text-[9px] font-semibold uppercase tracking-wide text-bolt-elements-textSecondary">
              {copy['chatControls.power.proBadge']}
            </span>
          ) : (
            <span
              className={classNames(
                'flex h-4 w-4 shrink-0 items-center justify-center rounded border',
                value.highEffort && value.buildTier !== 'lite'
                  ? 'border-transparent'
                  : 'border-bolt-elements-borderColor',
              )}
              style={
                value.highEffort && value.buildTier !== 'lite'
                  ? { background: 'var(--vc-ide-accent-action)' }
                  : undefined
              }
            >
              {value.highEffort && value.buildTier !== 'lite' ? (
                <span className="i-ph:check-bold text-xs text-white" aria-hidden />
              ) : null}
            </span>
          )}
        </button>

        {/* Turbo — Power only, OFF by default, enabled per-org by an admin. */}
        <button
          type="button"
          role="switch"
          aria-checked={value.turboMode && value.buildTier === 'max'}
          disabled={disabled || value.buildTier !== 'max' || !turboAvailable}
          onClick={() => setTurbo(!value.turboMode)}
          data-testid="agent-switch-turbo"
          title={
            value.buildTier !== 'max'
              ? copy['chatControls.power.turboPower']
              : turboAvailable
                ? copy['chatControls.power.turboAvailable']
                : copy['chatControls.power.turboOrganization']
          }
          className={classNames(
            'flex items-center justify-between rounded-lg px-2 py-1.5 text-left text-xs transition-colors disabled:cursor-not-allowed',
            value.buildTier !== 'max' || !turboAvailable
              ? 'opacity-60'
              : 'hover:bg-bolt-elements-background-depth-2 disabled:opacity-50',
            value.turboMode ? 'text-bolt-elements-textPrimary' : 'text-bolt-elements-textSecondary',
          )}
        >
          <span className="flex flex-col">
            <span className="flex items-center gap-2 font-medium">
              <span
                className="i-ph:gauge text-sm"
                style={value.turboMode ? { color: 'var(--vc-ide-accent-action)' } : undefined}
                aria-hidden
              />
              {copy['chatControls.power.turbo']}
            </span>
            <span className="pl-5 text-[10px] text-bolt-elements-textSecondary">
              {copy['chatControls.power.turboDescription']}
            </span>
          </span>
          {!turboAvailable && value.buildTier === 'max' ? (
            <span className="shrink-0 rounded-full border border-bolt-elements-borderColor px-1.5 text-[9px] font-semibold uppercase tracking-wide text-bolt-elements-textSecondary">
              {copy['chatControls.power.organizationBadge']}
            </span>
          ) : (
            <span
              className={classNames(
                'flex h-4 w-4 shrink-0 items-center justify-center rounded border',
                value.turboMode && value.buildTier === 'max'
                  ? 'border-transparent'
                  : 'border-bolt-elements-borderColor',
              )}
              style={
                value.turboMode && value.buildTier === 'max' ? { background: 'var(--vc-ide-accent-action)' } : undefined
              }
            >
              {value.turboMode && value.buildTier === 'max' ? (
                <span className="i-ph:check-bold text-xs text-white" aria-hidden />
              ) : null}
            </span>
          )}
        </button>
      </div>

      {!highEffortAvailable || (!turboAvailable && value.buildTier === 'max') ? (
        <button
          type="button"
          onClick={() => onUpgrade?.()}
          className="mt-2 flex w-full items-center justify-center gap-1 rounded-lg px-2 py-1.5 text-[11px] font-semibold text-white transition-opacity hover:opacity-90"
          style={{ background: 'var(--ecode-accent)' }}
        >
          <span className="i-ph:lightning text-xs" aria-hidden />
          {copy['chatControls.power.upgrade']}
        </button>
      ) : null}
    </>
  );

  const ligneDeCout = (
    <div className="mt-2 flex items-center justify-between border-t border-bolt-elements-borderColor px-1 pt-2 text-xs">
      <span className="text-bolt-elements-textSecondary">{copy['chatControls.power.estimated']}</span>
      <span className="inline-flex items-center gap-1 font-semibold text-bolt-elements-textPrimary">
        <span className="i-ph:sparkle text-sm" style={{ color: 'var(--vc-ide-accent-action)' }} aria-hidden />
        {formatChatControlsCost(estimatedCents, language)}
      </span>
    </div>
  );

  return (
    <div
      ref={rootRef}
      data-escape-owner={advancedOpen ? 'agent-settings' : undefined}
      className={classNames(
        'relative flex items-center',
        compact ? 'bolt-agent-power-compact' : 'flex-wrap gap-2',
        className,
      )}
    >
      {!advancedOpen && saveNotice && noticeTarget ? createPortal(saveNotice, noticeTarget) : null}
      {compact ? compactTrigger : segmentedControl}
      {compact ? null : advancedTrigger}
      {compact ? null : costChip}

      <p className="sr-only" data-testid="agent-mode-hint" id={hintId}>
        {value.buildTier === 'lite' ? copy['chatControls.power.liteGuardrail'] : activeTier.hint}
      </p>
      {advancedOpen
        ? porterHorsDuComposeur(
            <div
              id={panelId}
              ref={panelRef}
              data-escape-owner="agent-settings"
              role="dialog"
              aria-label={copy['chatControls.power.dialogAria']}
              className={classNames(
                'bolt-agent-power-popover mb-2 w-[min(18rem,calc(100vw-2rem))] max-w-[calc(100vw-2rem)] rounded-xl border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 p-3 shadow-xl',
                ancre ? 'bolt-agent-power-popover-flottant' : 'absolute bottom-full left-0 z-50',
              )}
              style={ancre ? { position: 'fixed', left: ancre.left, bottom: ancre.bottom } : undefined}
            >
              {compact ? (
                <>
                  {saveNotice}
                  <FeuilleDesModes
                    copy={copy}
                    modes={BUILD_TIER_IDS.filter((mode) => modeAvailable(mode))}
                    modeActif={value.buildTier}
                    libelleDuMode={(mode: AgentBuildTier) => {
                      const palier = buildTiers.find((entry) => entry.id === mode) ?? activeTier;

                      return { label: palier.label, hint: palier.hint };
                    }}
                    catalogues={CATALOGUE_INTEGRE}
                    sondes={sondes ?? []}
                    choixParMode={choixParMode}
                    onChoisirMode={selectMode}
                    onChoisirModele={choisirModele}
                    avance={reglagesAvances}
                    disposition={ancre ? 'cote-a-cote' : 'feuille'}
                  />
                  {choixParMode[value.buildTier]?.modele ? (
                    <p className="mt-2 text-xs text-bolt-elements-textSecondary" role="note">
                      {copy['chatControls.power.explicitBudget']}
                    </p>
                  ) : null}
                  {choixParMode[value.buildTier]?.modele && projectId ? (
                    <ExplicitProjectBudget key={projectId} projectId={projectId} language={language} />
                  ) : null}
                  {planFirstToggle}
                  {ligneDeCout}
                </>
              ) : (
                <>
                  <p className="px-1 pb-1 text-[10px] font-semibold uppercase tracking-wide text-bolt-elements-textSecondary">
                    {copy['chatControls.power.dialogTitle']}
                  </p>
                  {reglagesAvances}
                  {ligneDeCout}
                </>
              )}
            </div>,
          )
        : null}
    </div>
  );
}

/*
 * Sur téléphone, le panneau se rend à la racine du gabarit mobile — hors du
 * composeur et de ses ancêtres qui bornent un élément fixé (voir
 * feuille-mobile.ts). Sur bureau, il reste ancré à son déclencheur.
 */
function porterHorsDuComposeur(panneau: React.ReactElement) {
  if (typeof document === 'undefined') {
    return panneau;
  }

  /*
   * Téléphone : la racine du gabarit mobile, pour que `.bolt-responsive-ide-mobile`
   * reste un ancêtre et que les règles de feuille s'appliquent.
   * Bureau : `document.body`, faute de quoi le panneau reste rogné par
   * `overflow: hidden` du composeur. Dans les DEUX cas on sort de la chaîne
   * d'ancêtres : c'est elle, et elle seule, qui rendait le panneau invisible.
   */
  return createPortal(panneau, cibleFeuilleMobile(document) ?? document.body);
}
