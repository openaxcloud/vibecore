/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PublicationReplit } from './PublicationReplit';
import { createI18nInstance } from '~/lib/i18n/runtime';

afterEach(cleanup);

it.each([
  ['fr', 'Accès configuré par mot de passe', 'Accès public configuré', 'Accès à vérifier'],
  ['en', 'Password protection configured', 'Public access configured', 'Check access'],
])('labels each published address independently (%s)', (language, protectedLabel, publicLabel, unknownLabel) => {
  const restricted = {
    mode: 'password',
    get password() {
      throw new Error('Unexpected credential read');
    },
    get passwordHash() {
      throw new Error('Unexpected credential read');
    },
  };
  const deployments = [
    { id: 'restricted', provider: 'static', metadata: { access: restricted } },
    { id: 'open', provider: 'static', metadata: { access: { mode: 'public' } } },
    { id: 'missing', provider: 'static' },
    { id: 'pending', provider: 'static', metadata: { access: { mode: 'pending' } } },
    { id: 'error', provider: 'static', metadata: { access: { mode: 'error' } } },
    { id: 'external', provider: 'vercel' },
    { id: 'locked', provider: 'static', metadata: { access: { mode: 'locked' } } },
  ].map((deployment) => ({ ...deployment, status: 'READY', url: `https://example.invalid/${deployment.id}` }));

  const { getByTestId } = render(
    <PublicationReplit
      deployments={[
        ...['BUILDING', 'FAILED'].map((status) => ({
          ...deployments[1],
          status,
          url: `https://example.invalid/${status}`,
        })),
        ...deployments,
        ...['BUILDING', 'FAILED'].map((status) => ({ ...deployments[1], url: `https://example.invalid/${status}` })),
      ]}
      language={language}
      ilYA={() => ''}
    />,
  );

  const rows = within(getByTestId('publication-domaines')).getAllByRole('listitem');

  expect(rows.map((row) => row.textContent)).toEqual([
    ...deployments.map((item, i) => item.url + ([protectedLabel, publicLabel][i] ?? unknownLabel)),
    ...['BUILDING', 'FAILED'].map((status) => `https://example.invalid/${status}` + unknownLabel),
  ]);
});

it.each([
  ['READY', 'password', '2026-01-02', false, 'Password protection configured'],
  ['FAILED', 'public', '2026-01-02', false, 'Check access'],
  ['QUEUED', 'public', '2026-01-02', false, 'Check access'],
  ['READY', 'password', '2026-01-01', false, 'Check access: password protection may apply'],
  ['READY', 'password', '2026-01-01', true, 'Check access: password protection may apply'],
  ['FAILED', 'public', '2026-01-01', true, 'Check access'],
] as const)('reused address: %s/%s on %s, public first %s', (status, mode, date, publicFirst, expected) => {
  const url = 'https://reused.invalid';

  const older = {
    url,
    provider: 'static',
    status: 'READY',
    createdAt: '2026-01-01T00:00:00.000Z',
    metadata: { access: { mode: 'public' } },
  };

  const other = { ...older, status, createdAt: date + 'T00:00:00.000Z', metadata: { access: { mode } } };
  const deployments = publicFirst ? [older, other] : [other, older];
  const { getByTestId } = render(<PublicationReplit deployments={deployments} language="en" ilYA={() => ''} />);

  expect(within(getByTestId('publication-domaines')).getByRole('listitem').textContent).toBe(url + expected);
});

it.each([
  ['en', 'Copy this address', 'Select the address below and copy it manually.'],
  ['fr', 'Copier cette adresse', 'Sélectionnez l’adresse ci-dessous et copiez-la manuellement.'],
])(
  'offers manual copying in the connected domains list after clipboard refusal (%s)',
  async (language, action, hint) => {
    const url = 'https://synthetic.example.invalid';
    vi.stubGlobal(
      'navigator',
      Object.assign(Object.create(navigator), {
        clipboard: { writeText: vi.fn().mockRejectedValue(new Error('Denied')) },
      }),
    );

    try {
      const { getByTestId } = render(
        <PublicationReplit language={language} deployments={[{ id: 'd', status: 'READY', url }]} ilYA={() => ''} />,
      );

      const row = within(getByTestId('publication-domaines'));
      fireEvent.click(row.getByRole('button', { name: action }));
      expect((await row.findByRole('status')).textContent).toBe(hint);

      const field = row.getByRole('textbox', { name: action }) as HTMLInputElement;
      field.focus();
      expect(field.value.slice(field.selectionStart!, field.selectionEnd!)).toBe(url);
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

it.each([
  ['en', 'preview', 'Preview', 'draft'],
  ['fr', 'preview', 'Aperçu', 'brouillon'],
  ['fr', 'production', 'Production', 'brouillon'],
  ['en', 'production', 'Production', 'draft'],
])(
  'distinguishes %s %s from the working draft without assuming public access',
  (language, environment, label, draft) => {
    const { getByTestId } = render(
      <PublicationReplit
        deployments={[{ id: 'one', environment, status: 'READY', url: 'https://example.invalid/app' }]}
        language={language}
        ilYA={() => '2 min'}
      />,
    );
    expect(getByTestId('publication-pastille').textContent).toBe(label);
    expect(getByTestId('publication-version').textContent).toContain(draft);
    expect(getByTestId('publication-version').textContent).not.toMatch(/public access|accès public/i);
  },
);

it('identifies a draft, then labels the previous link after a failed attempt', () => {
  const view = render(<PublicationReplit deployments={[]} language="en" ilYA={() => ''} />);
  expect(view.getByTestId('publication-version').textContent).toContain('draft');
  expect(view.getByTestId('publication-pastille').textContent).toBe('Not published');
  view.rerender(
    <PublicationReplit
      deployments={[
        { id: 'retry', status: 'FAILED', environment: 'production' },
        { id: 'previous', status: 'READY', environment: 'preview', url: 'https://example.invalid/last' },
      ]}
      language="en"
      ilYA={() => '2 min'}
    />,
  );
  expect(view.getByTestId('publication-version').textContent).toContain('earlier publication');
  expect(view.getByTestId('publication-pastille').textContent).toBe('Failed');
});

describe.each([
  ['fr', 'Non confirmée', 'Accès à vérifier', 'Accès configuré par mot de passe'],
  ['en', 'Unconfirmed', 'Check access', 'Password protection configured'],
])('publication receipt (%s)', (language, unconfirmed, check, protectedLabel) => {
  const props = { language, ilYA: () => '' };

  const old = {
    id: 'old',
    environment: 'production',
    status: 'READY',
    provider: 'static',
    createdAt: '2026-01-01',
    url: 'https://app.invalid/',
    metadata: { access: { mode: 'public' } },
  };

  it.each([null, 'http://', 'https://', 'https:///path', 'https://host:bad', 'https://bad host'])(
    'keeps the receipt without offering an invalid address (%s)',
    (url) => {
      const row = { ...old, url };
      const view = render(<PublicationReplit {...props} deployments={[row]} currentDeployment={row} />);
      expect(view.getByTestId('publication-pastille').textContent).toBe(unconfirmed);
      expect(view.getByTestId('publication-version').textContent).toMatch(
        /Aucun lien confirmé|No link has been confirmed/,
      );
      expect(view.queryByTestId('publication-domaines')).toBeNull();
      expect(view.container.querySelector('a[target="_blank"]')).toBeNull();
      expect(view.getByRole('button', { name: /copyUrl|Copy URL|Copier l’URL/ }).hasAttribute('disabled')).toBe(true);
    },
  );

  it('only opens and copies HTTPS production links while preserving HTTP previews', async () => {
    const fr = language === 'fr';
    const copy = fr ? 'Copier l’URL' : 'Copy URL';
    const address = fr ? 'Copier cette adresse' : 'Copy this address';
    const i18n = createI18nInstance(fr ? 'fr' : 'en');
    const http = 'http://fixture.invalid/';
    const https = 'https://fixture.invalid/';

    const panel = (url: string, environment = 'production') => {
      const row = { ...old, environment, url };
      return (
        <I18nextProvider i18n={i18n}>
          <PublicationReplit {...props} deployments={[row]} currentDeployment={row} />
        </I18nextProvider>
      );
    };

    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText } }));

    try {
      const view = render(panel(http));
      const badge = () => view.getByTestId('publication-pastille').textContent;
      expect(badge()).toBe(unconfirmed);
      expect(view.getByTestId('publication-version').textContent).toBe(
        fr ? 'Aucun lien confirmé pour cette version.' : 'No link has been confirmed for this version.',
      );
      expect(view.container.querySelector('a[target="_blank"]')).toBeNull();
      expect(view.queryByRole('button', { name: address })).toBeNull();

      const disabled = view.getByRole('button', { name: copy });
      expect(disabled.hasAttribute('disabled')).toBe(true);
      fireEvent.click(disabled);
      expect(writeText).not.toHaveBeenCalled();

      view.rerender(panel(https));
      expect(badge()).toBe('Production');
      expect(view.getByRole('link', { name: https }).getAttribute('href')).toBe(https);
      fireEvent.click(view.getByRole('button', { name: copy }));
      fireEvent.click(view.getByRole('button', { name: address }));
      expect(writeText.mock.calls).toEqual([[https], [https]]);
      await view.findByRole('button', { name: fr ? 'URL copiée' : 'URL copied' });

      view.rerender(panel(http, 'preview'));
      expect(badge()).toBe(fr ? 'Aperçu' : 'Preview');
      expect(view.getByRole('link', { name: http }).getAttribute('href')).toBe(http);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('rechecks the selected address after refreshing history without switching receipts', () => {
    const latest = { ...old, id: 'latest', createdAt: '2026-01-02', metadata: { access: { mode: 'password' } } };
    const view = render(<PublicationReplit {...props} deployments={[old]} currentDeployment={old} />);
    const label = () => view.getByTestId('publication-domaines').querySelector('small')?.textContent;
    expect(label()).toBe(language === 'fr' ? 'Accès public configuré' : 'Public access configured');
    view.rerender(<PublicationReplit {...props} deployments={[latest, old]} currentDeployment={old} />);
    expect(label()).toBe(check);
    view.rerender(<PublicationReplit {...props} deployments={[latest, old]} currentDeployment={latest} />);
    expect(label()).toBe(protectedLabel);
  });
});
