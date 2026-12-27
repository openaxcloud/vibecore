/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, expect, it, vi } from 'vitest';
import { ProjectExportButton } from './ProjectExportButton';
import { createI18nInstance } from '~/lib/i18n/runtime';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function show(language: string) {
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  render(
    <I18nextProvider i18n={createI18nInstance(language)}>
      <ProjectExportButton projectId="demo">ZIP</ProjectExportButton>
    </I18nextProvider>,
  );
  fireEvent.click(screen.getByRole('button'));

  return click;
}

it.each(['fr', 'en'])('offers explicit sign-in to the same project on 401 in %s', async (language) => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 401 })));

  const click = show(language);
  const signIn = await screen.findByRole('link', { name: language === 'fr' ? 'Se reconnecter' : 'Sign in' });
  expect(signIn.getAttribute('href')).toBe(
    '/login?returnTo=' + encodeURIComponent('/projects/demo/ide?panel=settings'),
  );
  expect(fetch).toHaveBeenCalledWith(
    '/api/projects/demo/project-action?intent=export',
    expect.objectContaining({ redirect: 'error', mode: 'same-origin', credentials: 'same-origin' }),
  );
  expect(click).not.toHaveBeenCalled();
});

it.each([
  [403, 'application/json'],
  [500, 'text/html'],
  [200, 'application/json'],
  [200, 'application/zip'],
] as const)('does not download failed or disguised responses (%s, %s)', async (status, type) => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockImplementation(() =>
      Promise.resolve(
        new Response('PRIVATE_DETAIL', {
          status,
          headers: { 'content-type': type, 'content-disposition': 'attachment' },
        }),
      ),
    ),
  );

  const click = show('en');
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toMatch(/Export failed/);
  expect(document.body.textContent).not.toContain('PRIVATE_DETAIL');
  expect(screen.queryByRole('link')).toBeNull();
  expect(click).not.toHaveBeenCalled();
  expect(screen.getByRole('button').hasAttribute('disabled')).toBe(false);
});
