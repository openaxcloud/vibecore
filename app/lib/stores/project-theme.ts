import { DEFAULT_THEME, isThemePreference, kTheme, prefersDark, resolveAppliedTheme, type Theme } from './theme';
import { readThemeCookie } from './theme-cookie';

/**
 * Thème effectif de l’IDE. Seule une couleur fixe est marquée explicite
 * pour que `applyProjectThemePreference` ne persiste ni la couleur
 * dérivée du système ni le défaut de l’IDE.
 */
export type ResolutionThemeProjet = { theme: Theme; explicite: boolean };

export function resolveProjectThemePreference(preference: unknown): ResolutionThemeProjet {
  if (preference === 'dark' || preference === 'light') {
    return { theme: preference, explicite: true };
  }

  /*
   * 'system' / non renseigné → on cherche un choix EXPLICITE avant de retomber
   * sur le défaut.
   *
   *   1. le cookie partagé `ecode_theme`, qui porte le choix fait sur n'importe
   *      quelle surface E-Code (site public, tableau de bord, Paramètres) ;
   *   2. la bascule persistée par origine (`bolt_theme`).
   *
   * L'oubli du point 1 était un vrai défaut, mesuré en live : avec
   * `ecode_theme=dark`, l'accueil, le tableau de bord et les Paramètres passaient
   * bien en sombre, mais l'IDE seul restait en clair — puis écrasait `bolt_theme`
   * avec ce clair, si bien qu'un simple passage dans l'IDE finissait par épingler
   * TOUTE l'application en clair.
   *
   * Le choix global « Système » suit l’appareil, même si cette origine
   * conserve une ancienne couleur. Ne jamais persister la couleur dérivée.
   * Sans préférence enregistrée, conserver le défaut de l’IDE.
   */
  const partage = readThemeCookie();

  const choix = isThemePreference(partage)
    ? partage
    : typeof localStorage !== 'undefined'
      ? localStorage.getItem(kTheme)
      : null;

  if (choix === 'system') {
    return { theme: resolveAppliedTheme(choix, prefersDark()), explicite: false };
  }

  if (choix === 'dark' || choix === 'light') {
    return { theme: choix, explicite: true };
  }

  return { theme: DEFAULT_THEME, explicite: false };
}
