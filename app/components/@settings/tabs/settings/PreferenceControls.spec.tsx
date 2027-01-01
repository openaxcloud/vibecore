/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider, useTranslation } from 'react-i18next';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LanguageSwitch } from '~/components/i18n/LanguageSwitch';
import { ThemeSwitch } from '~/components/ui/ThemeSwitch';
import { detectUserLanguage, setUserLanguagePreference, USER_LANGUAGE_STORAGE_KEY } from '~/lib/i18n/language';
import { createI18nInstance } from '~/lib/i18n/runtime';
import { kTheme, setThemePreference, themeStore } from '~/lib/stores/theme';

/*
 * Limit the fixture to the two SettingsTab controls. Replace page navigation
 * with an explicit remount that reads the browser preference again.
 */
function Controls() {
  const { t } = useTranslation();

  return (
    <>
      <LanguageSwitch onLanguageChange={vi.fn()} />
      <ThemeSwitch title={t('settingsPreferences.theme.action')} />
    </>
  );
}

function mountControls() {
  return render(
    <I18nextProvider i18n={createI18nInstance(detectUserLanguage())}>
      <Controls />
    </I18nextProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  document.cookie = 'vibecore-lang=; Max-Age=0; Path=/';
  document.cookie = 'ecode_theme=; Max-Age=0; Path=/';
});

describe('Settings preference controls', () => {
  it.each([
    ['en', 'fr', 'French', 'Langue actuelle : Français'],
    ['fr', 'en', 'Anglais', 'Current language: English'],
  ] as const)('switches %s to %s with a simulated server', (from, to, label, current) => {
    const server = { language: from as string };

    const request = vi.fn(async (_url: string, init: RequestInit) => {
      server.language = JSON.parse(String(init.body)).language;
      return new Response(null, { status: 204 });
    });

    vi.stubGlobal('fetch', request);
    setUserLanguagePreference(from);

    const view = mountControls();
    const target = screen.getByRole('button', { name: label, pressed: false });

    expect(target.textContent).toBe(to.toUpperCase());
    fireEvent.click(target);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith(
      '/api/user/preferences',
      expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ language: to }) }),
    );
    expect(server.language).toBe(to);
    expect(localStorage.getItem(USER_LANGUAGE_STORAGE_KEY)).toBe(to);
    expect(document.cookie).toContain(`vibecore-lang=${to}`);
    view.unmount();
    mountControls();
    fireEvent.click(screen.getByRole('button', { name: current, pressed: true }));
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('keeps French locally when the simulated PATCH fails', async () => {
    const request = vi.fn().mockRejectedValue(new Error('offline'));

    vi.stubGlobal('fetch', request);
    setUserLanguagePreference('en');

    const view = mountControls();

    fireEvent.click(screen.getByRole('button', { name: 'French' }));
    expect(request).toHaveBeenCalledTimes(1);
    await expect(request.mock.results[0].value).rejects.toThrow('offline');
    view.unmount();
    mountControls();
    expect(screen.getByRole('button', { name: 'Langue actuelle : Français', pressed: true })).toBeTruthy();
  });

  it.each([
    ['fr', 'light', 'dark', 'Basculer entre les thèmes clair et sombre'],
    ['en', 'dark', 'light', 'Switch light/dark theme'],
  ] as const)('toggles %s from %s to %s locally', (language, from, to, label) => {
    const request = vi.fn();

    vi.stubGlobal('fetch', request);
    setUserLanguagePreference(language);
    setThemePreference(from);

    const view = mountControls();

    fireEvent.click(screen.getByRole('button', { name: label }));
    expect(document.documentElement.dataset.theme).toBe(to);
    expect(localStorage.getItem(kTheme)).toBe(to);
    view.unmount();
    mountControls();
    expect(themeStore.get()).toBe(to);
    fireEvent.click(screen.getByRole('button', { name: label }));
    expect(document.documentElement.dataset.theme).toBe(from);
    expect(request).not.toHaveBeenCalled();
  });
});
