import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DomainValue } from './DeploymentOverview';

import {
  avisDuDeploiement,
  domainesConnectes,
  formaterMontant,
  gabaritsDisponibles,
  tarifDuGabarit,
  etapeCourante,
  etapesDePublication,
  etatDePastille,
  invitePourReparerLaPublication,
  intentionDeRepublication,
  lignesDeJournal,
  publicationEnCours,
  previousRollbackTarget,
  resumeDesEchecs,
  revisionCourte,
  type CarteTarifaire,
  type Deploiement,
  type Etape,
} from './publication';
import { validPublicationId } from './publication-selection';
import {
  formatPublicationCopy as texte,
  getPublicationCopy,
  type PublicationCopy,
} from '~/lib/i18n/catalogs/publication';

/*
 * RP-PUBLISH-01…06 — le panneau « Publishing » de Replit, sur nos données.
 *
 * Captures d'Avi, 08/09 21:00-21:02 : titre et sous-titre, « Adjust settings »,
 * barre d'étapes segmentée (bleue en cours, rose en échec, grise en attente),
 * liste de contrôle, journaux en ligne repliables, bandeau « N builds failed »
 * avec « Fix with Agent » et son menu, « View all failed builds », état courant
 * avec pastille, domaines, partage, infrastructure, historique, et le bouton
 * « Republish » collant en bas.
 *
 * Ce que ce composant N'INVENTE PAS : les étapes de migration de base de
 * données que montre Replit (nous n'avons pas ce pipeline), une URL quand
 * aucune n'existe, ni une date quand l'API n'en donne pas. Le langage visuel
 * est repris ; les données restent les nôtres.
 */

/** Où la réparation doit être menée : dans le fil courant, ou dans un fil neuf. */
export type CibleDeReparation = 'conversation' | 'tache';

export interface DemandeDeReparation {
  invite: string;
  cible: CibleDeReparation;
}

type ScopedDeployment = Deploiement & { projectId?: string; workspaceId?: string };

export interface PublicationReplitProps {
  deployments: readonly ScopedDeployment[];

  /** Undefined before a submission, null until its receipt is confirmed. */
  currentDeployment?: ScopedDeployment | null;
  selectPublication?: (id: string) => void;
  busy?: boolean;
  language?: string | null;
  carteTarifaire?: CarteTarifaire | null;
  onOuvrirLesSecrets?: () => void;
  onOuvrirLaBaseDeDonnees?: () => void;
  onAction?: (intent: 'cancel' | 'redeploy' | 'rollback', deploymentId: string) => void;
  onRepublier?: () => void;
  onAjusterLesReglages?: () => void;
  onAnnuler?: (deploymentId: string) => void;

  /*
   * BUG-PUBLISH-REPARER-CIBLE-001 — UNE DEMANDE, PAS DEUX ARGUMENTS.
   *
   * Cette prop déclarait `(invite: string, cible: 'conversation' | 'tache')`.
   * L'hôte, lui, branchait une fonction à UN seul paramètre. TypeScript
   * l'accepte : la bivariance des paramètres laisse passer une fonction moins
   * gourmande là où on en déclare une plus large. Le `cible` partait donc à
   * chaque clic et n'arrivait jamais — « Réparer dans une nouvelle tâche »
   * faisait exactement, et silencieusement, ce que faisait « Réparer dans la
   * conversation ».
   *
   * Un OBJET ferme ce trou : un hôte qui reçoit `{ invite, cible }` ne peut pas
   * l'accepter en croyant recevoir une chaîne — le compilateur refuse.
   */
  onReparerAvecAgent?: (demande: DemandeDeReparation) => void;
  onAjouterUnDomaine?: () => void;
  ilYA: (date: string | undefined | null) => string;
}

function Icone({ etat }: { etat: Etape['etat'] }) {
  const classe =
    etat === 'fait'
      ? 'i-ph:check-bold'
      : etat === 'encours'
        ? 'i-svg-spinners:90-ring-with-bg'
        : etat === 'echec'
          ? 'i-ph:pause-bold'
          : 'i-ph:clock';

  return <span className={classe} aria-hidden />;
}

function Segment({ etape, libelle, nomme }: { etape: Etape; libelle: string; nomme: boolean }) {
  return (
    <li className="bolt-publication-segment" data-etat={etape.etat} data-nomme={nomme ? 'true' : undefined}>
      {nomme ? <span className="bolt-publication-segment-libelle">{libelle}</span> : null}
      <Icone etat={etape.etat} />
    </li>
  );
}

/* La barre segmentée : l'étape courante porte son nom, les autres une icône. */
function BarreDesEtapes({ etapes, copy }: { etapes: Etape[]; copy: PublicationCopy }) {
  const courante = etapeCourante(etapes);

  return (
    <ol className="bolt-publication-etapes" data-testid="publication-etapes">
      {etapes.map((etape) => (
        <Segment
          key={etape.id}
          etape={etape}
          nomme={etape.id === courante?.id}
          libelle={copy[`publication.step.${etape.id}` as const]}
        />
      ))}
    </ol>
  );
}

function Carte({ titre, action, children }: { titre: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="bolt-publication-carte">
      <header className="bolt-publication-carte-entete">
        <h3>{titre}</h3>
        {action}
      </header>
      {children}
    </section>
  );
}

function sharingKey(deployments: readonly Deploiement[], url: string, selected?: Deploiement | null) {
  const matching = deployments.filter((item) => typeof item.url === 'string' && item.url.trim() === url);

  // The selected receipt may predate another configuration at this address.
  if (selected && matching[0]?.id !== selected.id) {
    return 'publication.sharingUnknown';
  }

  const newest = matching[0]?.createdAt;

  /*
   * The API orders by createdAt DESC without a tie-breaker. Equal (or missing)
   * creation times cannot establish which configuration supersedes the others.
   */
  const candidates = matching.filter((item) => !newest || !item.createdAt || item.createdAt === newest);

  const modes = candidates.map((item) =>
    item.status === 'READY' && item.provider === 'static' ? item.metadata?.access?.mode : undefined,
  );

  if (modes.includes('password')) {
    return modes.every((mode) => mode === 'password')
      ? 'publication.sharingPassword'
      : 'publication.sharingMaybePassword';
  }

  return modes.length && modes.every((mode) => mode === 'public')
    ? 'publication.sharingPublic'
    : 'publication.sharingUnknown';
}

export const PublicationReplit = memo(
  ({
    deployments,
    currentDeployment,
    selectPublication,
    busy = false,
    language,
    carteTarifaire,
    onOuvrirLesSecrets,
    onOuvrirLaBaseDeDonnees,
    onAction,
    onRepublier,
    onAjusterLesReglages,
    onAnnuler,
    onReparerAvecAgent,
    onAjouterUnDomaine,
    ilYA,
  }: PublicationReplitProps) => {
    const actionLocked = useRef(false);
    const [actionPending, setActionPending] = useState(false);
    useEffect(() => {
      if (!busy) {
        actionLocked.current = false;
        setActionPending(false);
      }
    }, [busy, deployments]);

    const act = (callback: () => void) => {
      if (busy || actionLocked.current) {
        return;
      }

      actionLocked.current = true;
      setActionPending(true);
      callback();
    };

    const pending = busy || actionPending;
    const { t } = useTranslation();
    const copy = getPublicationCopy(language);
    const dernier = currentDeployment === undefined ? deployments[0] : (currentDeployment ?? undefined);

    const results = useMemo(
      () => (currentDeployment === undefined ? deployments : currentDeployment ? [currentDeployment] : []),
      [currentDeployment, deployments],
    );
    const rollbackTarget = previousRollbackTarget(
      currentDeployment === undefined
        ? deployments
        : currentDeployment
          ? [currentDeployment, ...deployments.filter((row) => row.id !== currentDeployment.id)]
          : [],
    );

    const dejaPublie = deployments.length > 0;
    const target = intentionDeRepublication(dernier ? [dernier] : []);
    const descriptionId = useId();
    const selectedIndex = deployments.findIndex((item) => item.id === dernier?.id);
    const newerBuild = deployments.find((row, index) => index < selectedIndex && publicationEnCours(row));

    const etapes = useMemo(() => etapesDePublication(dernier), [dernier]);
    const journal = useMemo(() => lignesDeJournal(dernier), [dernier]);

    // « Nous avons mis en veille votre projet X… » : dit ici, pas enfoui dans le journal.
    const avis = useMemo(() => avisDuDeploiement(dernier), [dernier]);
    const echecs = useMemo(() => resumeDesEchecs(results), [results]);
    const domaines = useMemo(() => domainesConnectes(results), [results]);

    // Validate the selected row in isolation, even if an older preview shares its URL.
    const previousPublication = !dernier || !domainesConnectes([dernier]).length;

    const missingLink = dernier?.status === 'READY' && previousPublication;
    const selectedRow = deployments[selectedIndex];

    const identifiedReceipt =
      validPublicationId(dernier?.id) &&
      (dernier.environment === 'preview' ||
        dernier.environment === 'staging' ||
        dernier.environment === 'production') &&
      selectedRow?.status === 'READY' &&
      selectedRow.environment === dernier.environment &&
      selectedRow.provider === dernier.provider &&
      selectedRow.projectId === dernier.projectId &&
      selectedRow.workspaceId === dernier.workspaceId &&
      selectedRow.url === dernier.url &&
      deployments.filter((row) => row.id === dernier.id).length === 1;

    const unconfirmed =
      currentDeployment === null || missingLink || (dernier?.status === 'READY' && !identifiedReceipt);

    const gabarits = useMemo(() => gabaritsDisponibles(carteTarifaire), [carteTarifaire]);

    const retryButton = useRef<HTMLButtonElement>(null);
    const cancelButton = useRef<HTMLButtonElement | null>(null);
    const restoreFocus = useRef(false);

    const trackCancel = useCallback((button: HTMLButtonElement | null) => {
      if (!button && cancelButton.current === document.activeElement) {
        restoreFocus.current = true;
      }

      cancelButton.current = button;
    }, []);

    useEffect(() => {
      if (restoreFocus.current) {
        restoreFocus.current = false;

        if (dernier?.status === 'FAILED' && document.activeElement === document.body) {
          retryButton.current?.focus();
        }
      }
    });

    const enCours = publicationEnCours(dernier);

    /*
     * A selected historical row may still have a working link. Only the
     * unique, latest receipt can describe the current publication as ready.
     */
    const publicationHeading = () => {
      if (enCours) {
        return copy['publication.publishing'];
      }

      if (dernier?.status === 'FAILED') {
        return copy['publication.status.echec'];
      }

      if (dernier?.status === 'CANCELED') {
        return copy['publication.state.annule'];
      }

      if (pending || selectedIndex > 0) {
        return copy['publication.selectedVersion'];
      }

      if (!previousPublication && identifiedReceipt && selectedIndex === 0) {
        return copy['publication.status.live'];
      }

      return copy['publication.unconfirmed'];
    };

    /*
     * BaseChat sends both callbacks through submitDeployment. Keep the settings
     * path whenever the sticky action cannot submit exactly the same request.
     */
    const sameAction = Boolean(
      onRepublier && onAction && !enCours && target.geste === 'redeploy' && target.deploymentId === dernier?.id,
    );

    const pastille = unconfirmed ? 'aucun' : etatDePastille(dernier);

    const cible = dernier?.environment;
    const currentLabel = pastille === 'live' && (cible === 'production' || cible === 'preview') ? cible : pastille;

    const version = previousPublication
      ? 'publication.previousVersion'
      : cible === 'preview'
        ? 'publication.previewVersion'
        : cible === 'production'
          ? 'publication.productionVersion'
          : 'publication.unknownVersion';

    const [journauxOuverts, setJournauxOuverts] = useState(false);
    const [echecsOuverts, setEchecsOuverts] = useState(false);
    const [menuReparation, setMenuReparation] = useState(false);
    const [copie, setCopie] = useState<string | null>(null);
    const [adresseACopier, setAdresseACopier] = useState<string | null>(null);
    const tentativeDeCopie = useRef(0);
    const [reglages, setReglages] = useState(false);

    const reparer = useCallback(
      (cible: CibleDeReparation) => {
        setMenuReparation(false);
        onReparerAvecAgent?.({
          invite: invitePourReparerLaPublication({
            nombreDEchecs: echecs?.nombre ?? 1,
            provider: dernier?.provider ?? undefined,
            environment: dernier?.environment ?? undefined,
            journal,
          }),
          cible,
        });
      },
      [dernier, echecs, journal, onReparerAvecAgent],
    );

    const resumeDePublication = (deploiement: Deploiement) => {
      if (deploiement.status === 'READY' || deploiement.status === 'FAILED') {
        const label =
          deploiement.status === 'FAILED'
            ? copy['publication.failedAgo']
            : deploiement.environment === 'preview'
              ? copy['publication.previewAgo']
              : copy['publication.publishedAgo'];
        return texte(label, {
          ago: ilYA(deploiement.completedAt ?? deploiement.updatedAt ?? deploiement.createdAt),
        });
      }

      if (deploiement.status === 'CANCELED') {
        return copy['publication.state.annule'];
      }

      return copy[`publication.status.${etatDePastille(deploiement)}`];
    };

    const copier = useCallback(async (adresse: string) => {
      const tentative = ++tentativeDeCopie.current;
      setAdresseACopier(null);
      setCopie(null);

      try {
        await navigator.clipboard.writeText(adresse);

        if (tentative !== tentativeDeCopie.current) {
          return;
        }

        setCopie(adresse);
        setTimeout(() => {
          if (tentative === tentativeDeCopie.current) {
            setCopie(null);
          }
        }, 2000);
      } catch {
        if (tentative === tentativeDeCopie.current) {
          setAdresseACopier(adresse);
        }
      }
    }, []);

    return (
      <div className="bolt-publication" data-testid="publication">
        <header className="bolt-publication-entete">
          <h2>{target.geste === 'redeploy' ? copy['publication.title'] : copy['publication.titleFirst']}</h2>
          <p>{copy['publication.subtitle']}</p>
          <button
            type="button"
            className="bolt-publication-reglages"
            data-testid="publication-reglages"
            aria-expanded={reglages}
            onClick={() => {
              setReglages((ouvert) => !ouvert);
              onAjusterLesReglages?.();
            }}
          >
            {reglages ? (
              <>
                <span className="i-ph:arrow-left" aria-hidden />
                {copy['publication.settings.cancel']}
              </>
            ) : (
              copy['publication.adjustSettings']
            )}
          </button>
        </header>

        {/*
         * RP-PUBLISH-07…12 — l'écran « Ajuster les réglages ».
         *
         * On reprend la disposition de Replit — rangées à résumé aligné à
         * droite, conséquence écrite sous chaque action — mais AUCUN
         * interrupteur décoratif : les modules suggérés de Replit (notifications
         * de disponibilité, statistiques, widget de retour, badge de parrainage)
         * ne commandent rien chez nous, et un interrupteur qui ne commande rien
         * fait mentir le produit. Ils reviendront le jour où le réglage existe.
         */}
        {reglages ? (
          <div className="bolt-publication-reglages-corps" data-testid="publication-reglages-corps">
            <Carte
              titre={copy['publication.settings.secrets']}
              action={
                onOuvrirLesSecrets ? (
                  <button type="button" onClick={onOuvrirLesSecrets}>
                    {copy['publication.settings.secretsOpen']}
                  </button>
                ) : undefined
              }
            >
              <p className="bolt-publication-vide">{copy['publication.settings.secretsDetail']}</p>
            </Carte>

            <Carte titre={copy['publication.settings.resources']}>
              <p className="bolt-publication-vide">{copy['publication.settings.resourcesDetail']}</p>
              <p className="bolt-publication-quand">{dernier?.machineSize ?? copy['publication.unknownScaling']}</p>
            </Carte>

            {/* RP-PUBLISH-10 — le prix vient de la carte tarifaire ACTIVE, jamais de la capture. */}
            <Carte titre={copy['publication.settings.machine']}>
              <p className="bolt-publication-vide">{copy['publication.settings.machineDetail']}</p>
              <ul className="bolt-publication-gabarits" data-testid="publication-gabarits">
                {gabarits.map((gabarit) => {
                  const tarif = tarifDuGabarit(carteTarifaire, gabarit.key);
                  const courant = gabarit.key === (dernier?.machineSize ?? carteTarifaire?.defaultMachineSize);

                  return (
                    <li key={gabarit.key} data-courant={courant ? 'true' : undefined}>
                      <div>
                        <strong>{gabarit.label}</strong>
                        {courant ? <em>{copy['publication.settings.current']}</em> : null}
                      </div>
                      <span>
                        {tarif
                          ? `${texte(copy['publication.settings.perMonthContinuous'], {
                              amount: formaterMontant(tarif.centsParMois, language),
                            })} · ${texte(copy['publication.settings.perHour'], {
                              amount: formaterMontant(tarif.centsParHeure, language, 4),
                            })}`
                          : copy['publication.settings.noPrice']}
                      </span>
                    </li>
                  );
                })}
              </ul>
              <p className="bolt-publication-vide">{copy['publication.settings.changeMachine']}</p>
            </Carte>

            <Carte
              titre={copy['publication.settings.database']}
              action={
                onOuvrirLaBaseDeDonnees ? (
                  <button type="button" onClick={onOuvrirLaBaseDeDonnees}>
                    {copy['publication.settings.databaseOpen']}
                  </button>
                ) : undefined
              }
            >
              <p className="bolt-publication-vide">{copy['publication.settings.databaseDetail']}</p>
            </Carte>

            {/* Chaque action porte SA conséquence sous elle, comme sur la capture. */}
            <Carte titre={copy['publication.settings.manage']}>
              <ul className="bolt-publication-gestes" data-testid="publication-gestes">
                {enCours && dernier?.id ? (
                  <li>
                    <button
                      type="button"
                      disabled={pending || !onAction}
                      onClick={() => onAction?.('cancel', dernier.id!)}
                    >
                      <span className="i-ph:pause" aria-hidden />
                      {copy['publication.settings.cancelDeploy']}
                    </button>
                    <p>{copy['publication.settings.cancelDeployDetail']}</p>
                  </li>
                ) : null}
                {sameAction ? (
                  <li>
                    <p>{copy['publication.settings.redeployDetail']}</p>
                  </li>
                ) : dernier?.id ? (
                  <li>
                    <button
                      type="button"
                      disabled={pending || !onAction}
                      onClick={() => act(() => onAction?.('redeploy', dernier.id!))}
                    >
                      <span className="i-ph:rocket-launch" aria-hidden />
                      {copy['publication.settings.redeploy']}
                    </button>
                    <p>{copy['publication.settings.redeployDetail']}</p>
                  </li>
                ) : null}
                {rollbackTarget?.id ? (
                  <li>
                    <button
                      type="button"
                      disabled={pending || !onAction}
                      onClick={() => onAction?.('rollback', rollbackTarget.id!)}
                    >
                      <span className="i-ph:arrow-counter-clockwise" aria-hidden />
                      {copy['publication.settings.rollback']}
                    </button>
                    <p>{copy['publication.settings.rollbackDetail']}</p>
                  </li>
                ) : null}
              </ul>
            </Carte>
          </div>
        ) : (
          <>
            {/* La carte de publication : étapes, et journaux en ligne. */}
            {dernier ? (
              <section className="bolt-publication-carte bolt-publication-encours" data-testid="publication-encours">
                <header className="bolt-publication-carte-entete">
                  <h3>{publicationHeading()}</h3>
                  {enCours && dernier.startedAt ? (
                    <span className="bolt-publication-depuis">
                      {texte(copy['publication.startedAgo'], { ago: ilYA(dernier.startedAt) })}
                    </span>
                  ) : null}
                  <div className="bolt-publication-carte-actions">
                    {enCours && dernier.id && onAnnuler ? (
                      <button ref={trackCancel} type="button" disabled={pending} onClick={() => onAnnuler(dernier.id!)}>
                        {copy['publication.cancel']}
                      </button>
                    ) : null}
                    {journal.length > 0 ? (
                      <button
                        type="button"
                        aria-expanded={journauxOuverts}
                        data-testid="publication-bascule-journaux"
                        onClick={() => setJournauxOuverts((ouvert) => !ouvert)}
                      >
                        {journauxOuverts ? copy['publication.hideLogs'] : copy['publication.showLogs']}
                        <span className={journauxOuverts ? 'i-ph:caret-up' : 'i-ph:caret-down'} aria-hidden />
                      </button>
                    ) : null}
                  </div>
                </header>

                {!unconfirmed && <BarreDesEtapes etapes={etapes} copy={copy} />}

                {avis ? (
                  <p
                    className="bolt-publication-avis break-words [overflow-wrap:anywhere]"
                    role="status"
                    data-testid="publication-avis"
                  >
                    {avis}
                  </p>
                ) : null}

                {journauxOuverts && journal.length > 0 ? (
                  <pre className="bolt-publication-journal" data-testid="publication-journal">
                    {journal.join('\n')}
                  </pre>
                ) : null}
              </section>
            ) : null}

            {/* Le bandeau d'échec, et « Réparer avec l'agent ». */}
            {echecs ? (
              <section className="bolt-publication-echec" role="alert" data-testid="publication-echec">
                <span className="bolt-publication-echec-icone i-ph:warning" aria-hidden />
                <div className="bolt-publication-echec-texte">
                  <strong>
                    {texte(echecs.nombre > 1 ? copy['publication.buildsFailed'] : copy['publication.buildFailed'], {
                      count: echecs.nombre,
                    })}
                  </strong>
                  {dernier?.status === 'FAILED' && domaines.length > 0 && (
                    <p>{copy['publication.failedReplacement']}</p>
                  )}
                  <p>{copy['publication.buildsFailedHelp']}</p>
                </div>
                <div className="bolt-publication-echec-actions">
                  <div className="bolt-publication-reparer">
                    <button type="button" data-testid="publication-reparer" onClick={() => reparer('conversation')}>
                      <span className="i-ph:sparkle" aria-hidden />
                      {copy['publication.fixWithAgent']}
                    </button>
                    <button
                      type="button"
                      aria-label={copy['publication.fixOptions']}
                      aria-expanded={menuReparation}
                      data-testid="publication-reparer-menu"
                      onClick={() => setMenuReparation((ouvert) => !ouvert)}
                    >
                      <span className="i-ph:caret-down" aria-hidden />
                    </button>
                    {menuReparation ? (
                      <ul className="bolt-publication-reparer-menu" data-testid="publication-reparer-options">
                        <li>
                          <button type="button" onClick={() => reparer('conversation')}>
                            <span className="i-ph:chat" aria-hidden />
                            {copy['publication.fixInCurrentChat']}
                          </button>
                        </li>
                        <li>
                          <button type="button" onClick={() => reparer('tache')}>
                            <span className="i-ph:plus" aria-hidden />
                            {copy['publication.fixInNewTask']}
                          </button>
                        </li>
                      </ul>
                    ) : null}
                  </div>
                  {journal.length > 0 ? (
                    <button type="button" onClick={() => setJournauxOuverts(true)}>
                      {copy['publication.viewLogs']}
                    </button>
                  ) : null}
                </div>
              </section>
            ) : null}

            {/* L'historique des échecs, replié. */}
            {echecs ? (
              <div className="bolt-publication-echecs-liste">
                <button
                  type="button"
                  aria-expanded={echecsOuverts}
                  data-testid="publication-bascule-echecs"
                  onClick={() => setEchecsOuverts((ouvert) => !ouvert)}
                >
                  <span className="i-ph:arrows-down-up" aria-hidden />
                  {copy['publication.viewAllFailedBuilds']}
                  {echecs.dernierA ? (
                    <span className="bolt-publication-fraicheur">
                      {texte(copy['publication.mostRecent'], { ago: ilYA(echecs.dernierA) })}
                    </span>
                  ) : null}
                  <span className={echecsOuverts ? 'i-ph:caret-up' : 'i-ph:caret-down'} aria-hidden />
                </button>
                {echecsOuverts ? (
                  <ul data-testid="publication-echecs-details">
                    {echecs.echecs.map((echec, index) => (
                      <li key={echec.id ?? index}>
                        <code>{revisionCourte(echec) ?? echec.id?.slice(0, 9) ?? '—'}</code>
                        <span>
                          {texte(copy['publication.failedAgo'], { ago: ilYA(echec.completedAt ?? echec.updatedAt) })}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : null}

            {selectPublication && deployments.length > 0 && (currentDeployment === null || deployments.length > 1) && (
              <label>
                {copy['publication.chooseVersion']}
                <select
                  disabled={pending}
                  value={currentDeployment?.id ?? ''}
                  onChange={(event) => selectPublication(event.target.value)}
                >
                  <option value="" disabled>
                    {copy['publication.chooseVersion']}
                  </option>
                  {deployments.map((row, index) =>
                    validPublicationId(row.id) && deployments.filter((other) => other.id === row.id).length === 1 ? (
                      <option key={row.id} value={row.id}>
                        {row.createdAt ? ilYA(row.createdAt) : index + 1} · {resumeDePublication(row)} ·{' '}
                        {row.id.slice(-8)}
                      </option>
                    ) : null,
                  )}
                </select>
              </label>
            )}
            {domaines[0] ? (
              <>
                <p className="bolt-publication-quand" data-testid="publication-version">
                  {copy[version]}
                </p>
                <a className="bolt-publication-voir" href={domaines[0]} target="_blank" rel="noreferrer noopener">
                  {copy[previousPublication ? 'publication.viewPrevious' : 'publication.viewApp']}
                  <span className="i-ph:arrow-square-out" aria-hidden />
                </a>
                <DomainValue
                  url={domaines[0]}
                  copyLabel={previousPublication ? copy['publication.copyPrevious'] : undefined}
                />
              </>
            ) : currentDeployment !== undefined ? (
              <button type="button" disabled>
                {t('idePanels.deployment.copyUrl')}
              </button>
            ) : null}
            <a href="/usage">{t('idePanels.deployment.seeUsage')}</a>

            <Carte
              titre={
                currentDeployment && deployments.length > 1
                  ? copy['publication.selectedVersion']
                  : copy['publication.currentStatus']
              }
              action={
                <span className="bolt-publication-pastille" data-etat={pastille} data-testid="publication-pastille">
                  {unconfirmed ? copy['publication.unconfirmed'] : copy[`publication.status.${currentLabel}` as const]}
                </span>
              }
            >
              {dernier?.status === 'FAILED' || (dernier?.status === 'READY' && !unconfirmed) ? (
                <p className="bolt-publication-quand">{resumeDePublication(dernier)}</p>
              ) : null}
              {(!dernier || (missingLink && !domaines.length)) && (
                <p className="bolt-publication-quand" data-testid="publication-version">
                  {copy[unconfirmed ? 'publication.noConfirmedLink' : 'publication.draft']}
                </p>
              )}
            </Carte>

            <Carte
              titre={copy['publication.connectedDomains']}
              action={
                onAjouterUnDomaine ? (
                  <button type="button" onClick={onAjouterUnDomaine}>
                    {copy['publication.addDomain']}
                  </button>
                ) : undefined
              }
            >
              {domaines.length > 0 ? (
                <ul className="bolt-publication-domaines" data-testid="publication-domaines">
                  {domaines.map((domaine) => {
                    const label = copy[sharingKey(deployments, domaine, currentDeployment)];

                    return (
                      <li key={domaine}>
                        <div className="grid min-w-0 flex-1">
                          <span>{domaine}</span>
                          <small>{label}</small>
                          {adresseACopier === domaine && (
                            <>
                              <p role="status">{copy['publication.copyManually']}</p>
                              <input
                                className="min-w-0 w-full"
                                aria-label={copy['publication.copyDomain']}
                                readOnly
                                value={domaine}
                                onFocus={(event) => event.currentTarget.select()}
                              />
                            </>
                          )}
                        </div>
                        <button
                          type="button"
                          aria-label={copy['publication.copyDomain']}
                          onClick={() => void copier(domaine)}
                        >
                          <span className={copie === domaine ? 'i-ph:check' : 'i-ph:copy'} aria-hidden />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="bolt-publication-vide">
                  {copy[currentDeployment !== undefined ? 'publication.noConfirmedLink' : 'publication.noDomain']}
                </p>
              )}
            </Carte>

            <Carte titre={copy['publication.infrastructure']}>
              <dl className="bolt-publication-infra" data-testid="publication-infra">
                <div>
                  <dt>{copy['publication.provider']}</dt>
                  <dd>{dernier?.provider ?? '—'}</dd>
                </div>
                <div>
                  <dt>{copy['publication.environment']}</dt>
                  <dd>{dernier?.environment ?? '—'}</dd>
                </div>
                <div>
                  <dt>{copy['publication.scaling']}</dt>
                  <dd>{dernier?.machineSize ?? copy['publication.unknownScaling']}</dd>
                </div>
              </dl>
            </Carte>

            <Carte titre={copy['publication.publishHistory']}>
              {deployments.length > 0 ? (
                <ul className="bolt-publication-historique" data-testid="publication-historique">
                  {deployments.slice(0, 10).map((deploiement, index) => (
                    <li key={deploiement.id ?? index}>
                      <code>{revisionCourte(deploiement) ?? deploiement.id?.slice(0, 9) ?? '—'}</code>
                      <span>{resumeDePublication(deploiement)}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="bolt-publication-vide">{copy['publication.noHistory']}</p>
              )}
            </Carte>
          </>
        )}

        <div className="bolt-publication-pied">
          <p id={descriptionId} className="bolt-publication-quand" style={{ overflowWrap: 'anywhere' }}>
            {target.geste === 'assistant' ? (
              copy['publication.wizardHint']
            ) : (
              <>
                {copy['publication.selectedVersion']} · <bdi>{target.deploymentId}</bdi>
                {newerBuild?.id ? (
                  <>
                    <br />
                    {copy['publication.publishingNow']} · <bdi>{newerBuild.id}</bdi>
                  </>
                ) : null}
              </>
            )}
          </p>
          <button
            aria-describedby={descriptionId}
            type="button"
            className="bolt-publication-republier"
            ref={retryButton}
            data-testid="publication-republier"
            disabled={enCours || pending || !onRepublier}
            onClick={() => {
              if (!dejaPublie) {
                onRepublier?.();
              } else {
                act(() => onRepublier?.());
              }
            }}
          >
            <span className="i-ph:rocket-launch" aria-hidden />
            {target.geste === 'redeploy'
              ? copy['publication.republish']
              : dejaPublie
                ? copy['publication.openWizard']
                : copy['publication.publish']}
          </button>
        </div>
      </div>
    );
  },
);
