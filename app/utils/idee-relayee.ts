/**
 * L'IDÉE TAPÉE SUR L'ACCUEIL, RELAYÉE JUSQU'AU COMPOSEUR DE NOUVEAU PROJET.
 *
 * L'accueil la dépose dans `sessionStorage` (jamais dans l'URL : ni historique,
 * ni Referer) avec `composerBuildIntent=1` ; `/projects/new` la soumet à
 * l'arrivée. Ce relais n'avait pas de date.
 *
 * BUG-QA0928-IDEE-PERDUE-INSCRIPTION — mesuré le 2026-09-28 : une idée restée
 * dans l'onglet (inscription arrivée sur le tableau de bord, visite abandonnée)
 * se relançait TOUTE SEULE au prochain « Nouveau projet », des heures plus
 * tard, et créait un projet que l'utilisateur n'avait pas redemandé — avec le
 * crédit consommé.
 *
 * Désormais l'accueil date le relais, et une idée sans date ou plus vieille
 * qu'une heure est oubliée au lieu d'être soumise. Une heure couvre largement
 * connexion + inscription + vérification ; au-delà, ce n'est plus la même
 * intention.
 */

export const CLE_IDEE = 'pendingAppDescription';
export const CLE_INTENTION = 'composerBuildIntent';
export const CLE_DATE = 'pendingAppDescriptionAt';
export const DUREE_DE_VALIDITE_MS = 60 * 60 * 1000;

/** Les clés du relais, à effacer ensemble. */
export const CLES_DU_RELAIS = [CLE_IDEE, CLE_INTENTION, CLE_DATE, 'pendingBuildMode', 'triggerBuildOnLanding'];

type Rangement = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** À appeler par l'accueil au moment où il dépose l'idée. */
export function daterLeRelais(rangement: Rangement, maintenant = Date.now()): void {
  rangement.setItem(CLE_DATE, String(maintenant));
}

export function oublierLeRelais(rangement: Rangement): void {
  for (const cle of CLES_DU_RELAIS) {
    rangement.removeItem(cle);
  }
}

// An interrupted login or project loader must not trigger automatic creation on retry.
export function markHomeReview() {
  try {
    if (sessionStorage.getItem(CLE_INTENTION) === '1') {
      sessionStorage.setItem(CLE_INTENTION, 'review');
    }
  } catch {
    // The browser may deny access to tab storage.
  }
}

/**
 * L'idée à soumettre, ou `null`. Une idée périmée (sans date, date illisible, ou
 * plus vieille que la durée de validité) est oubliée : elle ne ressurgira plus.
 */
export function lireIdeeRelayee(
  rangement: Rangement,
  maintenant = Date.now(),
  intent: '1' | 'review' = '1',
): string | null {
  const idee = rangement.getItem(CLE_IDEE)?.trim();

  if (rangement.getItem(CLE_INTENTION) !== intent || !idee) {
    return null;
  }

  const date = Number(rangement.getItem(CLE_DATE));

  const fraiche =
    Number.isFinite(date) && date > 0 && maintenant - date >= 0 && maintenant - date <= DUREE_DE_VALIDITE_MS;

  if (!fraiche) {
    oublierLeRelais(rangement);
    return null;
  }

  return idee;
}

// A registration draft is for review. It never sets the homepage build intent.
export const REGISTRATION_DRAFT_DESTINATION = '/projects/new?draft=registration';
export const REGISTRATION_DRAFT_KEY = 'registrationReviewDraft';

// Only a homepage handoff can start a review. Keep the original deadline through edits and reloads.
const REVIEW = 'homepageIdeaReview';

export function clearHomeReview() {
  try {
    sessionStorage.removeItem(REVIEW);
  } catch {
    // Storage may be unavailable.
  }
}

export function readHomeReview(owner: string, entry: string, now = Date.now()): string | null {
  try {
    const idea = lireIdeeRelayee(sessionStorage, now, 'review');

    if (idea) {
      const at = Number(sessionStorage.getItem(CLE_DATE));

      oublierLeRelais(sessionStorage);
      clearHomeReview();

      try {
        sessionStorage.setItem(REVIEW, JSON.stringify({ owner, entry, at, idea }));
      } catch {
        // Keep the in-memory review even if storage is full.
      }

      return idea;
    }

    const saved = JSON.parse(sessionStorage.getItem(REVIEW) ?? 'null');

    if (
      saved?.owner === owner &&
      saved.entry === entry &&
      typeof saved.idea === 'string' &&
      Number.isFinite(saved.at) &&
      now >= saved.at &&
      now - saved.at <= DUREE_DE_VALIDITE_MS
    ) {
      return saved.idea;
    }
  } catch {
    // Ignore inaccessible or corrupt storage.
  }

  clearHomeReview();

  return null;
}

export function editHomeReview(owner: string, entry: string, idea: string) {
  try {
    const saved = JSON.parse(sessionStorage.getItem(REVIEW) ?? 'null');

    if (saved?.owner === owner && saved.entry === entry) {
      sessionStorage.setItem(REVIEW, JSON.stringify({ owner, entry, at: saved.at, idea }));
    }
  } catch {
    clearHomeReview();
  }
}
