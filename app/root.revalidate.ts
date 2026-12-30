import type { ShouldRevalidateFunction } from 'react-router';

/** Commit local IDE navigation before Back or reopening can observe a stale URL. */
export const shouldRevalidateRoot: ShouldRevalidateFunction = ({
  currentUrl,
  nextUrl,
  formMethod,
  defaultShouldRevalidate,
}) => {
  // Preserve explicit revalidation, submissions, locale changes and route changes.
  if (
    formMethod ||
    currentUrl.origin !== nextUrl.origin ||
    currentUrl.pathname !== nextUrl.pathname ||
    !/^\/[^/]+\/[^/]+\/ide\/?$/.test(currentUrl.pathname)
  ) {
    return defaultShouldRevalidate;
  }

  const current = new URL(currentUrl);
  const next = new URL(nextUrl);

  /*
   * The root locale and SEO data do not depend on a publication receipt.
   * Commit even an empty receipt before the refreshed panel can be reopened.
   */
  if (next.searchParams.get('panel') === 'deployments' && next.searchParams.has('publication')) {
    const changed = current.searchParams.get('publication') !== next.searchParams.get('publication');
    current.searchParams.delete('publication');
    next.searchParams.delete('publication');

    return changed && current.href === next.href ? false : defaultShouldRevalidate;
  }

  if (next.searchParams.get('panel') !== 'editor' || current.searchParams.get('panel') === 'editor') {
    return defaultShouldRevalidate;
  }

  current.searchParams.delete('panel');
  next.searchParams.delete('panel');

  // Root data is locale/SEO metadata; neither depends on the IDE panel.
  return current.href === next.href ? false : defaultShouldRevalidate;
};
