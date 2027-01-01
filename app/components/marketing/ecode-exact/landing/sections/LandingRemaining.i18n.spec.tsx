/** @vitest-environment jsdom */

import { act, cleanup, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';

import LandingCta from './LandingCTA';
import LandingLanguages from './LandingLanguages';
import LandingTestimonials from './LandingTestimonials';
import LandingTools from './LandingTools';
import {
  getMarketingLandingRemainingCopy,
  marketingLandingRemainingEn,
  marketingLandingRemainingFr,
} from '~/lib/i18n/catalogs/marketing-landing-remaining';
import { createI18nInstance } from '~/lib/i18n/runtime';

afterEach(() => cleanup());

function renderSections(language: 'en' | 'fr') {
  const i18n = createI18nInstance(language);

  render(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter>
        <LandingCta />
        <LandingTools />
        <LandingLanguages />
        <LandingTestimonials />
      </MemoryRouter>
    </I18nextProvider>,
  );

  return i18n;
}

describe('remaining homepage sections i18n', () => {
  it('lists project tools without audience, deployment or uptime claims in both languages', async () => {
    const i18n = renderSections('fr');
    const tools = () => screen.getByTestId('section-tools');
    const labels = () => Array.from(tools().querySelectorAll('li'), (item) => item.textContent);

    expect(labels()).toEqual([
      'Explorateur de fichiers',
      'Éditeur de code',
      'Recherche dans le projet',
      'Nom de la branche Git',
    ]);
    expect(tools().textContent).not.toMatch(/\d|%|SLA/u);
    expect(screen.getByTestId('section-cta').textContent).not.toMatch(/million/iu);

    await act(async () => {
      await i18n.changeLanguage('en');
    });
    expect(labels()).toEqual(['File explorer', 'Code editor', 'Project search', 'Git branch name']);
    expect(tools().textContent).not.toMatch(/\d|%|SLA/u);
    expect(screen.getByTestId('section-cta').textContent).not.toMatch(/million/iu);
  });

  it('renders professional French copy while preserving brands, people and technology names', () => {
    renderSections('fr');

    expect(screen.getByRole('heading', { name: 'Prêt à créer quelque chose d’exceptionnel ?' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Outils du projet' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Langages et frameworks' })).toBeTruthy();
    expect(screen.getByText('TypeScript')).toBeTruthy();
    expect(screen.getByText('Kubernetes')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'La confiance des leaders du secteur' })).toBeTruthy();
    expect(screen.getByText('Sarah Chen')).toBeTruthy();
    expect(screen.getByText('TechCorp Global')).toBeTruthy();
    expect(screen.getByText('CTO, entreprise technologique du Fortune 500')).toBeTruthy();
    expect(screen.getAllByRole('img', { name: '5 étoiles sur 5' })).toHaveLength(3);
    expect(document.body.textContent).not.toContain('Ready to build');
    expect(document.body.textContent).not.toContain('Active developers');
  });

  it('switches every section back to English live and keeps wrap-safe 44px calls to action', async () => {
    const i18n = renderSections('fr');
    const startButton = screen.getByRole('button', { name: 'Commencer à créer gratuitement' });

    expect(startButton.className).toContain('min-h-[44px]');
    expect(startButton.className).toContain('!whitespace-normal');

    await act(async () => {
      await i18n.changeLanguage('en');
    });

    expect(screen.getByRole('heading', { name: 'Ready to build something amazing?' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Project tools' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Languages and frameworks' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Trusted by industry leaders' })).toBeTruthy();
    expect(screen.getAllByRole('img', { name: '5 out of 5 stars' })).toHaveLength(3);
  });

  it('keeps catalog parity and uses English as the fallback', () => {
    expect(Object.keys(marketingLandingRemainingFr).sort()).toEqual(Object.keys(marketingLandingRemainingEn).sort());
    expect(getMarketingLandingRemainingCopy('de')['marketingLanding.cta.start']).toBe('Start building for free');
  });
});
