/*
 * RP-PUBLISH-01…06 — la publication à la Replit, mais sur NOS données.
 *
 * Les captures d'Avi (08/09, 21:00-21:02) montrent le panneau « Publishing » de
 * Replit : une barre d'étapes segmentée, une liste de contrôle, des journaux en
 * ligne, un bandeau d'échec avec « Fix with Agent », l'état courant, les
 * domaines, l'infrastructure et l'historique.
 *
 * On reprend le LANGAGE VISUEL, jamais les données : Replit affiche son propre
 * pipeline (migrations de base de données), que nous n'avons pas. Inventer ces
 * étapes ferait mentir le produit sur son propre état — le défaut que ce projet
 * a déjà payé deux fois. Nos étapes sont donc les nôtres, tirées du statut réel
 * d'un déploiement : QUEUED → BUILDING → READY, avec FAILED et CANCELED.
 */

export type StatutDeploiement = 'QUEUED' | 'BUILDING' | 'READY' | 'FAILED' | 'CANCELED' | (string & {});

export type EtatEtape = 'fait' | 'encours' | 'attente' | 'echec' | 'annule';

export interface Deploiement {
  id?: string;
  provider?: string;
  metadata?: { access?: { mode?: string } | null } | null;
  environment?: string;
  status?: StatutDeploiement;
  url?: string | null;
  commitSha?: string | null;
  branch?: string | null;
  framework?: string | null;
  machineSize?: string | null;
  rollbackUnavailableReason?: string | null;
  logs?: unknown;
  createdAt?: string | null;
  updatedAt?: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
}

/** The rollback endpoint takes the successful target release, not the failed release. */
export function previousRollbackTarget(deployments: readonly Deploiement[]): Deploiement | undefined {
  const current = deployments[0];

  return deployments
    .slice(1)
    .find(
      (deployment) =>
        Boolean(deployment.id) &&
        deployment.status === 'READY' &&
        !deployment.rollbackUnavailableReason &&
        deployment.provider === current?.provider &&
        deployment.environment === current?.environment,
    );
}

export interface Etape {
  id: 'file' | 'compilation' | 'publication';
  etat: EtatEtape;
}

/** Les journaux d'un déploiement, normalisés en lignes de texte. */
export function lignesDeJournal(deploiement: Deploiement | undefined): string[] {
  const brut = deploiement?.logs;

  if (typeof brut === 'string') {
    return brut.split('\n').filter((ligne) => ligne.trim().length > 0);
  }

  if (!Array.isArray(brut)) {
    return [];
  }

  return brut
    .map((entree) => {
      if (typeof entree === 'string') {
        return entree;
      }

      if (entree && typeof entree === 'object') {
        const objet = entree as Record<string, unknown>;

        const horodatage =
          typeof objet.at === 'string' ? objet.at : typeof objet.timestamp === 'string' ? objet.timestamp : '';

        const niveau = typeof objet.level === 'string' ? objet.level : '';

        const message =
          typeof objet.message === 'string' ? objet.message : typeof objet.log === 'string' ? objet.log : '';

        return [horodatage, niveau ? `${niveau}:` : '', message].filter(Boolean).join(' ');
      }

      return '';
    })
    .filter((ligne) => ligne.trim().length > 0);
}

/*
 * Où en est ce déploiement.
 *
 * Le seul point délicat est FAILED : le statut dit QUE ça a échoué, jamais OÙ.
 * On ne le devine pas — on le déduit de ce qu'on observe : si des journaux de
 * compilation existent, la compilation avait commencé, l'échec est donc là ;
 * sinon il est en amont, à la mise en file. Aucune autre étape n'est marquée
 * « faite » sur la foi d'une supposition.
 */
export function etapesDePublication(deploiement: Deploiement | undefined): Etape[] {
  const statut = deploiement?.status;
  const ids: Array<Etape['id']> = ['file', 'compilation', 'publication'];

  if (!deploiement || !statut) {
    return ids.map((id) => ({ id, etat: 'attente' }));
  }

  if (statut === 'READY') {
    return ids.map((id) => ({ id, etat: 'fait' }));
  }

  if (statut === 'CANCELED') {
    return ids.map((id) => ({ id, etat: 'annule' }));
  }

  if (statut === 'FAILED') {
    const aCompile = lignesDeJournal(deploiement).length > 0;

    return ids.map((id) => {
      if (id === 'file') {
        return { id, etat: aCompile ? 'fait' : 'echec' };
      }

      if (id === 'compilation') {
        return { id, etat: aCompile ? 'echec' : 'attente' };
      }

      return { id, etat: 'attente' };
    });
  }

  const courante: Etape['id'] = statut === 'BUILDING' ? 'compilation' : 'file';
  const rang = ids.indexOf(courante);

  return ids.map((id, index) => ({
    id,
    etat: index < rang ? 'fait' : index === rang ? 'encours' : 'attente',
  }));
}

/** L'étape que la barre segmentée doit nommer : celle qui se joue maintenant. */
export function etapeCourante(etapes: Etape[]): Etape | undefined {
  return etapes.find((etape) => etape.etat === 'encours' || etape.etat === 'echec') ?? etapes[etapes.length - 1];
}

export function publicationEnCours(deploiement: Deploiement | undefined): boolean {
  return deploiement?.status === 'QUEUED' || deploiement?.status === 'BUILDING';
}

/** L'état global montré par la pastille : Live / En cours / Échec / Aucun. */
export function etatDePastille(deploiement: Deploiement | undefined): 'live' | 'encours' | 'echec' | 'aucun' {
  if (!deploiement?.status) {
    return 'aucun';
  }

  if (deploiement.status === 'READY') {
    return 'live';
  }

  if (deploiement.status === 'FAILED') {
    return 'echec';
  }

  if (publicationEnCours(deploiement)) {
    return 'encours';
  }

  return 'aucun';
}

/*
 * Le bandeau d'échec de Replit — « 7 builds failed », et la fraîcheur du plus
 * récent. On ne compte QUE les échecs, jamais les annulations : un
 * déploiement annulé par l'utilisateur n'est pas une panne à réparer.
 */
export function resumeDesEchecs(deploiements: readonly Deploiement[] | undefined) {
  const echecs = (deploiements ?? []).filter((deploiement) => deploiement?.status === 'FAILED');

  if (echecs.length === 0) {
    return null;
  }

  const dates = echecs
    .map((echec) => Date.parse(echec.completedAt ?? echec.updatedAt ?? echec.createdAt ?? ''))
    .filter((valeur) => Number.isFinite(valeur));

  return {
    nombre: echecs.length,
    dernierA: dates.length > 0 ? new Date(Math.max(...dates)).toISOString() : undefined,
    echecs,
  };
}

/** Un identifiant de révision court, comme Replit : huit caractères. */
export function revisionCourte(deploiement: Deploiement | undefined): string | null {
  const sha = deploiement?.commitSha;

  return typeof sha === 'string' && sha.trim().length > 0 ? sha.trim().slice(0, 9) : null;
}

/** Adresses HTTP(S) valides des reçus READY, sans présumer de leur disponibilité. */
export function domainesConnectes(deploiements: readonly Deploiement[] | undefined): string[] {
  const vus = new Set<string>();

  for (const deploiement of deploiements ?? []) {
    if (deploiement.status !== 'READY') {
      continue;
    }

    const url = typeof deploiement.url === 'string' ? deploiement.url.trim() : '';

    if (!/^https?:\/\/[^/?#\\\s]/iu.test(url) || /[\\\s]/u.test(url)) {
      continue;
    }

    try {
      const parsed = new URL(url);

      if (deploiement.environment === 'production' && parsed.protocol !== 'https:') {
        continue;
      }

      if (parsed.hostname && !parsed.username && !parsed.password) {
        vus.add(url);
      }
    } catch {
      // Un reçu reste consultable même si son adresse est invalide.
    }
  }

  return [...vus];
}

/*
 * L'invite envoyée à l'agent par « Réparer avec l'agent ».
 *
 * Le même bouton existe dans l'onglet Sécurité (BUG-SECURITY-FIX-AGENT-001) :
 * une seule règle, deux surfaces (règle 7). L'invite porte le CONSTAT et les
 * journaux, jamais de valeurs de configuration.
 */
export function invitePourReparerLaPublication(input: {
  nombreDEchecs: number;
  provider?: string;
  environment?: string;
  journal?: readonly string[];
}): string {
  const entete =
    input.nombreDEchecs > 1 ? `${input.nombreDEchecs} publications ont échoué.` : 'La publication a échoué.';

  const contexte = [
    input.provider ? `Fournisseur : ${input.provider}.` : '',
    input.environment ? `Environnement : ${input.environment}.` : '',
  ]
    .filter(Boolean)
    .join(' ');

  const extrait = (input.journal ?? []).slice(-20);

  return [
    entete,
    contexte,
    'Analyse les journaux ci-dessous, trouve la cause première et corrige le projet pour que la publication aboutisse.',
    extrait.length > 0 ? `\nJournaux :\n${extrait.join('\n')}` : '',
  ]
    .filter(Boolean)
    .join(' ')
    .trim();
}

/* ------------------------------------------------------------------ */
/* RP-PUBLISH-10 — « Configuration de la machine », et son prix RÉEL.  */
/* ------------------------------------------------------------------ */

export interface GabaritDeMachine {
  key: string;
  label: string;
  vcpu?: number;
  ramGb?: number;
  computeUnitsPerSecond?: number;
  available?: boolean;
}

export interface CarteTarifaire {
  currency?: string;
  defaultMachineSize?: string;
  machineSizes?: readonly GabaritDeMachine[];
  compute?: {
    unitCents?: number;
    baseCentsPerMonth?: number;
  };
}

/** Les gabarits que le plan autorise vraiment — jamais ceux qu'il refuse. */
export function gabaritsDisponibles(carte: CarteTarifaire | null | undefined): GabaritDeMachine[] {
  return (carte?.machineSizes ?? []).filter((gabarit) => gabarit && gabarit.available !== false);
}

/*
 * Le coût d'un gabarit, calculé depuis la carte tarifaire active :
 *
 *   unités/seconde × cents/unité       = cents par seconde
 *   × 3600                             = cents par heure
 *   × 730 h + abonnement de base       = cents par mois s'il tourne en continu
 *
 * Les 730 heures sont la convention d'un mois moyen — c'est la même que celle
 * qui permet à Replit d'écrire « $15 per month ($0.0208/hour) ». On l'énonce
 * dans le libellé (« s'il tourne en continu ») parce que la facturation est à
 * l'usage : afficher un forfait sans le dire serait faux.
 *
 * Sans carte tarifaire, on ne rend RIEN — pas de prix inventé.
 */
export const HEURES_PAR_MOIS = 730;

export function tarifDuGabarit(
  carte: CarteTarifaire | null | undefined,
  cleDuGabarit: string | undefined,
): { centsParHeure: number; centsParMois: number } | null {
  const gabarit = gabaritsDisponibles(carte).find((candidat) => candidat.key === cleDuGabarit);
  const unites = gabarit?.computeUnitsPerSecond;
  const centsParUnite = carte?.compute?.unitCents;

  if (!gabarit || typeof unites !== 'number' || typeof centsParUnite !== 'number') {
    return null;
  }

  const centsParHeure = unites * centsParUnite * 3600;

  return {
    centsParHeure,
    centsParMois: centsParHeure * HEURES_PAR_MOIS + (carte?.compute?.baseCentsPerMonth ?? 0),
  };
}

export function formaterMontant(cents: number, langue: string | null | undefined, decimales = 2): string {
  const locale = (langue ?? '').toLowerCase().startsWith('fr') ? 'fr-FR' : 'en-US';

  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: decimales,
    maximumFractionDigits: decimales,
  }).format(cents / 100);
}

/**
 * BUG-DEPLOY-STATIC-FAIL-001 — « Échec », et rien d'autre.
 *
 * Avi, 09/09 : « impossible de déployer en réel, aucun fournisseur ne
 * fonctionne ». Sa capture montre la carte « Export statique · Aperçu » avec
 * la pastille Échec, trois boutons — et AUCUNE cause. Pour savoir pourquoi, il
 * fallait deviner qu'un autre onglet (« Journaux ») existe et aller y lire.
 *
 * Or la cause voyage DÉJÀ avec l'enregistrement : la charge utile porte les
 * journaux du déploiement, et le pipeline y écrit des codes précis
 * (`INSTALL_FAILED`, `BUILD_FAILED`, `PACKAGE_JSON_MISSING`,
 * `PROJECT_STORAGE_MISSING`, `BUILD_TIMEOUT`). Elle n'était simplement jamais
 * affichée là où l'utilisateur regarde.
 *
 * On rend la DERNIÈRE ligne d'erreur, celle qui a tué le déploiement — pas la
 * première, qui n'est souvent qu'un avertissement d'installation.
 */
export function causeDeLEchec(deploiement: Deploiement | undefined): string | null {
  if (!deploiement || deploiement.status !== 'FAILED') {
    return null;
  }

  const journaux = Array.isArray((deploiement as { logs?: unknown }).logs)
    ? ((deploiement as { logs: Array<{ level?: unknown; message?: unknown }> }).logs ?? [])
    : [];

  const lignes = journaux
    .filter((ligne) => typeof ligne?.message === 'string' && ligne.message.trim().length > 0)
    .map((ligne) => ({ niveau: String(ligne.level ?? ''), message: String(ligne.message).trim() }));

  const erreurs = lignes.filter((ligne) => ligne.niveau === 'error');
  const derniere = erreurs.length > 0 ? erreurs[erreurs.length - 1] : undefined;

  if (derniere) {
    return derniere.message;
  }

  /*
   * Aucune ligne n'est marquée `error` : certains chemins n'écrivent que le
   * CODE. On le cherche alors dans le texte, plutôt que de ne rien dire.
   */
  const codes =
    /(INSTALL_FAILED|BUILD_FAILED|BUILD_TIMEOUT|PACKAGE_JSON_MISSING|PROJECT_STORAGE_MISSING|AGENT_UNREACHABLE)/u;

  const parCode = lignes.filter((ligne) => codes.test(ligne.message));

  return parCode.length > 0 ? parCode[parCode.length - 1].message : null;
}

/*
 * Ce que le client doit savoir d'une publication même quand elle RÉUSSIT : la
 * dernière ligne d'avis (`warn`). Décision d'Avi du 2026-10-01 : publier peut
 * mettre en veille un autre projet du client — et on le lui DIT, dans la carte
 * qu'il regarde, pas dans un journal qu'il n'ouvrira pas.
 */
export function avisDuDeploiement(deploiement: Deploiement | undefined): string | null {
  const journaux = Array.isArray(deploiement?.logs)
    ? (deploiement.logs as Array<{ level?: unknown; message?: unknown }>)
    : [];

  const avis = journaux.filter(
    (ligne) => ligne?.level === 'warn' && typeof ligne.message === 'string' && ligne.message.trim().length > 0,
  );

  return avis.length > 0 ? String(avis[avis.length - 1].message).trim() : null;
}

/**
 * BUG-PUBLISH-NOOP-001 — ce que fait le bouton principal du panneau.
 *
 * Il était câblé sur un simple changement d'onglet : il affichait
 * « Republier », et ne republiait rien. Avi l'a mesuré à l'écran — « quand je
 * clique sur publish ça lance pas le déploiement ça me renvoi vers gérer ».
 *
 * La règle tient en une phrase : **s'il existe un déploiement à rejouer, on le
 * rejoue** — par l'intention `redeploy`, celle-là même que l'onglet Gérer
 * envoie déjà, donc aucun second chemin serveur à maintenir. Sinon il n'y a
 * rien à republier : on ouvre l'assistant de création, et le bouton dit
 * « Publier », pas « Republier ».
 *
 * La décision vit ici, hors du composant, pour qu'un test la tienne sans avoir
 * à monter le panneau entier.
 */
export type IntentionDeRepublication =
  | { readonly geste: 'redeploy'; readonly deploymentId: string }
  | { readonly geste: 'assistant' };

export function intentionDeRepublication(deploiements: readonly Deploiement[] | undefined): IntentionDeRepublication {
  const dernier = Array.isArray(deploiements) ? deploiements[0] : undefined;
  const identifiant = typeof dernier?.id === 'string' ? dernier.id.trim() : '';

  if (!identifiant) {
    return { geste: 'assistant' };
  }

  return { geste: 'redeploy', deploymentId: identifiant };
}
