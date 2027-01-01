/** @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { act, cleanup, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, expect, it } from 'vitest';
import LandingPreview from './LandingVideo';
import { landingScreenshot } from './landing-screenshot';
import { createI18nInstance } from '~/lib/i18n/runtime';

afterEach(cleanup);

it('uses the checked-in IDE screenshot at the existing anchor without a player or video source', () => {
  const i18n = createI18nInstance('en');

  const { container } = render(
    <I18nextProvider i18n={i18n}>
      <LandingPreview />
    </I18nextProvider>,
  );

  const image = screen.getByRole('img') as HTMLImageElement;
  const png = readFileSync('public/ecode-static/assets/product/ide.png');

  expect(image.closest('section')?.id).toBe('video-demo');
  expect(image.getAttribute('src')).toBe('/ecode-static/assets/product/ide.png');
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([landingScreenshot.width, landingScreenshot.height]);
  expect(container.querySelector('video, audio, source, track')).toBeNull();
  expect(container.innerHTML).not.toMatch(/platform-demo\.mp4|production.ready/i);
});

it('localizes the heading, alternative text and example disclaimer on a live language change', async () => {
  const i18n = createI18nInstance('fr');

  render(
    <I18nextProvider i18n={i18n}>
      <LandingPreview />
    </I18nextProvider>,
  );
  expect(screen.getByRole('heading', { name: 'Aperçu de l’éditeur' })).toBeTruthy();
  expect(screen.getByRole('img', { name: /Projet de démonstration E-Code/ })).toBeTruthy();
  expect(screen.getByText(/à titre indicatif/)).toBeTruthy();

  await act(async () => {
    await i18n.changeLanguage('en');
  });
  expect(screen.getByRole('heading', { name: 'Inside the editor' })).toBeTruthy();
  expect(screen.getByRole('img', { name: /Sample E-Code project/ })).toBeTruthy();
  expect(screen.getByText(/illustrative/)).toBeTruthy();
});
