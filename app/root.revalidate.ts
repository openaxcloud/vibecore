import type { ShouldRevalidateFunction } from 'react-router';

/** Panel changes must commit locally, even when the root loader is unreachable. */
export const shouldRevalidateRoot: ShouldRevalidateFunction = ({
  currentUrl,
  nextUrl,
  formMethod,
  defaultShouldRevalidate,
}) => {
  /*
   * The same IDE is also served at /@account/project, without the /ide suffix.
   * Preserve explicit revalidation, submissions, locale changes and route changes.
   */
  if (
    formMethod ||
    currentUrl.origin !== nextUrl.origin ||
    currentUrl.pathname !== nextUrl.pathname ||
    (!/^\/[^/]+\/[^/]+\/ide\/?$/.test(currentUrl.pathname) && !/^\/@[^/]+\/[^/]+\/?$/.test(currentUrl.pathname)) ||
    currentUrl.searchParams.get('panel') === nextUrl.searchParams.get('panel')
  ) {
    return defaultShouldRevalidate;
  }

  const current = new URL(currentUrl);
  const next = new URL(nextUrl);
  current.searchParams.delete('panel');
  next.searchParams.delete('panel');

  // Root data is locale/SEO metadata; neither depends on the IDE panel.
  return current.href === next.href ? false : defaultShouldRevalidate;
};
