/** @vitest-environment jsdom */
import { cleanup, render, within } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { PublicationReplit } from './PublicationReplit';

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
