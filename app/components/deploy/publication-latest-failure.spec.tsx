// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PublicationReplit } from './PublicationReplit';

afterEach(cleanup);

describe.each([
  ['fr', '1 publication a échoué', 'Voir les journaux'],
  ['en', '1 build failed', 'View logs'],
] as const)('latest failed deployment (%s)', (language, summary, details) => {
  it.each([false, true])(
    'keeps technical details behind the logs control (previous success: %s)',
    (previousSuccess) => {
      const history = previousSuccess ? [{ id: 'old', status: 'READY' }] : [];
      const retry = vi.fn();
      const props = { language, ilYA: () => '', onRepublier: retry };

      const { rerender } = render(
        <PublicationReplit {...props} deployments={[{ id: 'new', status: 'BUILDING' }, ...history]} />,
      );

      const message = 'BUILD_FAILED synthetic diagnostic line';
      rerender(
        <PublicationReplit
          {...props}
          deployments={[{ id: 'new', status: 'FAILED', logs: [{ level: 'error', message }] }, ...history]}
        />,
      );

      const alert = within(screen.getByRole('alert'));
      expect(alert.getByText(summary)).toBeTruthy();
      expect(alert.queryByText(message)).toBeNull();
      expect(screen.queryByTestId('publication-journal')).toBeNull();
      expect(screen.getByTestId('publication-pastille').dataset.etat).toBe('echec');
      fireEvent.click(alert.getByRole('button', { name: details }));
      expect(screen.getByTestId('publication-journal').textContent).toContain(message);
      fireEvent.click(screen.getByTestId('publication-republier'));
      expect(retry).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps the summary and retry when the failed deployment has no logs', () => {
    const retry = vi.fn();
    render(
      <PublicationReplit
        deployments={[{ id: 'new', status: 'FAILED' }]}
        language={language}
        ilYA={() => ''}
        onRepublier={retry}
      />,
    );

    const alert = within(screen.getByRole('alert'));
    expect(alert.getByText(summary)).toBeTruthy();
    expect(alert.queryByRole('button', { name: details })).toBeNull();
    fireEvent.click(screen.getByTestId('publication-republier'));
    expect(retry).toHaveBeenCalledTimes(1);
  });
});

it.each([
  [
    'fr',
    'Ouvrir la dernière publication réussie',
    'Copier le lien de la dernière publication réussie',
    'Ouvrir l’application',
  ],
  ['en', 'Open the last successful publication', 'Copy the last successful publication URL', 'View app'],
] as const)(
  'identifies and copies the served release during a retry (%s)',
  async (language, previous, copyPrevious, current) => {
    const a = { id: 'a', status: 'READY', url: 'https://a.example.test' };
    const b = { id: 'b', url: 'https://b.example.test' };
    const writeText = vi.fn().mockResolvedValue(undefined);
    const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });

    const panel = (status: string) => (
      <PublicationReplit language={language} deployments={[{ ...b, status }, a]} ilYA={() => ''} />
    );

    try {
      const { rerender } = render(panel('BUILDING'));

      for (const status of ['BUILDING', 'FAILED', 'READY']) {
        rerender(panel(status));

        const ready = status === 'READY';
        const url = ready ? b.url : a.url;
        const link = screen.getByRole('link', { name: ready ? current : previous });
        expect(link.getAttribute('href')).toBe(url);

        const controls = within(link.nextElementSibling as HTMLElement);
        const button = controls.getByRole('button', { name: ready ? 'idePanels.deployment.copyUrl' : copyPrevious });
        await act(async () => fireEvent.click(button));
        expect(writeText).toHaveBeenLastCalledWith(url);
      }
    } finally {
      if (original) {
        Object.defineProperty(navigator, 'clipboard', original);
      } else {
        Reflect.deleteProperty(navigator, 'clipboard');
      }
    }
  },
);

it.each([
  ['fr', 'Cette tentative n’a pas remplacé la dernière version publiée.'],
  ['en', 'This attempt did not replace the last published version.'],
] as const)('explains the effect of a failed replacement in %s', (language, explanation) => {
  const failed = { id: 'new', status: 'FAILED' };
  const served = { id: 'old', status: 'READY', url: 'https://old.example.test' };
  const props = { language, ilYA: () => '' };
  const { rerender } = render(<PublicationReplit {...props} deployments={[failed]} />);
  expect(screen.queryByText(explanation)).toBeNull();

  rerender(<PublicationReplit {...props} deployments={[failed, served]} />);
  expect(within(screen.getByRole('alert')).getByText(explanation)).toBeTruthy();

  rerender(<PublicationReplit {...props} deployments={[served, failed]} />);
  expect(screen.queryByText(explanation)).toBeNull();
});
