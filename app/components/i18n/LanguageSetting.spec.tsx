/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, expect, it, vi } from 'vitest';
import { LanguageSetting } from './LanguageSetting';
import { clearUserLanguagePreference, setUserLanguagePreference } from '~/lib/i18n/language';
import { createI18nInstance } from '~/lib/i18n/runtime';

afterEach(() => {
  cleanup();
  clearUserLanguagePreference();
  vi.unstubAllGlobals();
});

function mount(language: 'fr' | 'en') {
  return render(
    <I18nextProvider i18n={createI18nInstance(language)}>
      <form>
        <LanguageSetting />
      </form>
    </I18nextProvider>,
  );
}

it.each(['fr', 'en'] as const)('confirms %s only after reading it back, including after remount', async (language) => {
  setUserLanguagePreference(language);

  const stored = () => Response.json({ language });

  const api = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(stored())
    .mockResolvedValueOnce(Response.json({ language: language === 'fr' ? 'en' : 'fr' }))
    .mockResolvedValueOnce(stored())
    .mockResolvedValueOnce(stored())
    .mockResolvedValueOnce(stored());

  vi.stubGlobal('fetch', api);

  const view = mount(language);
  const retry = language === 'fr' ? 'Réessayer' : 'Retry';
  const saved = language === 'fr' ? /enregistrée/ : /saved/;

  expect(await screen.findByRole('alert')).toHaveTextContent(language === 'fr' ? /appareil/ : /device/);
  expect(screen.getByRole('combobox')).toHaveValue(language);

  const button = screen.getByRole('button', { name: retry });
  expect(button).toHaveAttribute('type', 'button');
  fireEvent.click(button);
  expect(await screen.findByRole('alert')).toBeVisible();
  expect(api).toHaveBeenNthCalledWith(
    2,
    '/api/user/preferences',
    expect.objectContaining({
      method: 'PATCH',
      body: JSON.stringify({ language }),
    }),
  );
  fireEvent.click(screen.getByRole('button', { name: retry }));
  expect(await screen.findByText(saved)).toBeVisible();
  expect(screen.queryByRole('button')).toBeNull();
  view.unmount();
  mount(language);
  expect(await screen.findByText(saved)).toBeVisible();
  expect(api.mock.calls.map(([, init]) => init.method)).toEqual(['GET', 'PATCH', 'GET', 'PATCH', 'GET', 'GET']);
});

it('keeps automatic detection local', () => {
  const api = vi.fn();
  vi.stubGlobal('fetch', api);
  mount('en');
  expect(screen.getByRole('combobox')).toHaveValue('auto');
  expect(api).not.toHaveBeenCalled();
});

it('offers another attempt after a network error and a failed write', async () => {
  setUserLanguagePreference('en');

  const api = vi
    .fn()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(new Response(null, { status: 503 }));
  vi.stubGlobal('fetch', api);
  mount('en');
  fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
  expect(await screen.findByRole('alert')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled();
  expect(api).toHaveBeenCalledTimes(2);
});

it('keeps a device-only preference without offering writes when there is no account', async () => {
  setUserLanguagePreference('fr');
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 401 })));
  mount('fr');
  expect(await screen.findByText(/appareil uniquement/)).toBeVisible();
  expect(screen.queryByRole('button')).toBeNull();
});

it('does not claim success for a malformed readback', async () => {
  setUserLanguagePreference('fr');
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('invalid')));
  mount('fr');
  expect(await screen.findByRole('alert')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Réessayer' })).toBeEnabled();
});
