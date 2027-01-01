/** @vitest-environment jsdom */
import { cleanup, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, expect, it, vi } from 'vitest';
import { DeployPublishCard } from './DeployPublishCard';
import { PublicationReplit } from './PublicationReplit';
import { createI18nInstance } from '~/lib/i18n/runtime';
import { shouldPollDeployments } from '~/routes/projects.$projectId.deployments.view';

// No address is supplied. Rendering the link or QR component would be a regression.
vi.mock('./DeploymentOverview', () => ({
  DomainValue: () => {
    throw new Error('Unexpected address for an unconfirmed preview');
  },
}));

vi.mock('react-router', () => ({
  useFetcher: () => ({
    state: 'idle',
    data: { detected: { mode: 'static', framework: 'HTML', reason: '' }, rateCard: null },
    load: vi.fn(),
  }),
  useRevalidator: () => ({ state: 'idle' }),
}));

afterEach(cleanup);

it.each([
  {
    language: 'fr',
    publish: 'Publier',
    publishing: 'Publication…',
    repeat: 'Republier',
    wizard: 'L’assistant s’ouvre avant la publication.',
    draft: 'Non publiée',
    pending: 'En cours',
    created: 'Aperçu créé hier',
    ago: 'hier',
    selected: 'Version sélectionnée',
    status: 'Non confirmée',
    guidance: 'Aucun lien confirmé pour cette version.',
    copy: 'Copier l’URL',
    hint: /Une fois l’application en ligne, vous pouvez partager son lien.*réglages d’accès/,
  },
  {
    language: 'en',
    publish: 'Publish',
    publishing: 'Publishing…',
    repeat: 'Republish',
    wizard: 'The wizard opens before you publish.',
    draft: 'Not published',
    pending: 'In-progress',
    created: 'Preview created yesterday',
    ago: 'yesterday',
    selected: 'Selected version',
    status: 'Unconfirmed',
    guidance: 'No link has been confirmed for this version.',
    copy: 'Copy URL',
    hint: /Once the app is online, you can share its link.*access settings/,
  },
] as const)('preview availability without a confirmed link ($language)', (labels) => {
  const i18n = createI18nInstance(labels.language);
  const action = vi.fn();
  const preview = { id: 'sample-preview', environment: 'preview', provider: 'static' };

  const panel = (status?: 'BUILDING' | 'READY') => {
    const current = status && { ...preview, status };
    return (
      <I18nextProvider i18n={i18n}>
        <PublicationReplit
          currentDeployment={current}
          deployments={current ? [current] : []}
          language={labels.language}
          ilYA={() => labels.ago}
          onRepublier={action}
        />
      </I18nextProvider>
    );
  };

  const view = render(panel());

  const button = (name: string, description?: string | RegExp) =>
    screen.getByRole<HTMLButtonElement>('button', { name, description });
  expect(button(labels.publish, labels.wizard).disabled).toBe(false);
  expect(screen.getByTestId('publication-pastille').textContent).toBe(labels.draft);

  for (const status of ['BUILDING', 'READY'] as const) {
    const building = status === 'BUILDING';
    view.rerender(panel(status));
    expect(screen.getByTestId('publication-pastille').textContent).toBe(building ? labels.pending : labels.status);
    expect(button(labels.repeat, new RegExp(labels.selected + '.*sample-preview')).disabled).toBe(building);
    expect(button(labels.copy).disabled).toBe(true);
    expect(screen.queryByTestId('publication-domaines')).toBeNull();
    expect(screen.queryAllByText(labels.created).length > 0).toBe(!building);

    if (!building) {
      expect(screen.getByTestId('publication-version').textContent).toBe(labels.guidance);
    }
  }

  const form = (status: 'BUILDING' | 'READY') => (
    <I18nextProvider i18n={i18n}>
      <DeployPublishCard
        projectId="sample"
        workspaceId="sample"
        busy={false}
        building={shouldPollDeployments([{ ...preview, status }])}
        onSubmit={action}
      />
    </I18nextProvider>
  );
  view.rerender(form('BUILDING'));
  expect(button(labels.publishing, labels.hint).disabled).toBe(true);
  view.rerender(form('READY'));
  expect(button(labels.publish, labels.hint).disabled).toBe(false);
  expect(action).not.toHaveBeenCalled();
});
