/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PublicationReplit } from './PublicationReplit';

afterEach(cleanup);

const receipt = {
  id: 'first',
  environment: 'production',
  url: 'https://receipt.invalid/',
  status: 'READY',
  startedAt: '2026-01-01T10:00:00Z',
};

for (const [language, ready, publishing, failed, historical, unknown] of [
  ['en', 'Ready', 'Publishing', 'Failed', 'Selected version', 'Unconfirmed'],
  ['fr', 'Prête', 'Publication', 'En échec', 'Version sélectionnée', 'Non confirmée'],
]) {
  const props = { language, ilYA: () => '10:00' };
  const heading = () => within(screen.getByTestId('publication-encours')).getByRole('heading').textContent;

  it(`tracks the selected receipt across republish and failure in ${language}`, () => {
    const onRepublier = vi.fn();
    const initial = { ...props, onRepublier, deployments: [receipt], currentDeployment: receipt };
    const view = render(<PublicationReplit {...initial} />);
    expect(heading()).toBe(ready);
    expect(screen.getByTestId('publication-encours').textContent).not.toContain('10:00');
    fireEvent.click(screen.getByTestId('publication-republier'));
    expect(onRepublier).toHaveBeenCalledOnce();
    expect(heading()).not.toBe(ready);

    const next = { ...receipt, id: 'second', status: 'BUILDING' };
    view.rerender(<PublicationReplit {...props} deployments={[next, receipt]} currentDeployment={receipt} />);
    expect(heading()).toBe(historical);
    view.rerender(<PublicationReplit {...props} deployments={[next, receipt]} currentDeployment={next} />);
    expect(heading()).toBe(publishing);
    expect(screen.getByTestId('publication-encours').textContent).toContain('10:00');

    const failure = { ...next, status: 'FAILED' };
    view.rerender(<PublicationReplit {...props} deployments={[failure, receipt]} currentDeployment={failure} />);
    expect(heading()).toBe(failed);

    const retry = { ...receipt, id: 'retry', environment: 'preview' };
    view.rerender(<PublicationReplit {...props} deployments={[retry, failure, receipt]} currentDeployment={retry} />);
    expect(heading()).toBe(ready);
  });

  it(`does not infer current success from an old URL or conflicting rows in ${language}`, () => {
    const view = render(<PublicationReplit {...props} deployments={[receipt]} currentDeployment={null} />);
    expect(screen.queryByTestId('publication-encours')).toBeNull();

    for (const deployments of [
      [receipt, receipt],
      [{ ...receipt, status: 'FAILED' }],
      [{ ...receipt, url: 'https://other.invalid/' }],
    ]) {
      view.rerender(<PublicationReplit {...props} deployments={deployments} currentDeployment={receipt} />);
      expect(heading()).toBe(unknown);
    }

    for (const url of [null, 'http://receipt.invalid/', 'invalid']) {
      view.rerender(
        <PublicationReplit
          {...props}
          deployments={[
            { ...receipt, url },
            { ...receipt, id: 'old' },
          ]}
        />,
      );
      expect(heading()).toBe(unknown);
    }
  });
}
