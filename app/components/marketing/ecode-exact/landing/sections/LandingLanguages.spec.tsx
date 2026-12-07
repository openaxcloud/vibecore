// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import { expect, it } from 'vitest';
import LandingLanguages from './LandingLanguages';
import { createI18nInstance } from '~/lib/i18n/runtime';

it.each([
  ['en', 'The managed Rust runtime is unavailable.'],
  ['fr', 'L’environnement d’exécution Rust géré est indisponible.'],
] as const)('associates the landing availability note with Rust (%s)', (language, notice) => {
  const html = renderToStaticMarkup(
    <I18nextProvider i18n={createI18nInstance(language)}>
      <LandingLanguages />
    </I18nextProvider>,
  );

  const page = new DOMParser().parseFromString(html, 'text/html');
  const tile = page.querySelector('[role="group"][aria-label="Rust"]');
  const note = page.getElementById(tile?.getAttribute('aria-describedby') ?? '');

  expect(tile?.textContent).toBe('Rust');
  expect(note?.textContent).toBe(notice);
  expect(page.querySelectorAll('[aria-describedby]')).toHaveLength(1);
});
