// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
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
