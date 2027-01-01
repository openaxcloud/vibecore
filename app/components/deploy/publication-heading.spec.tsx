/** @vitest-environment jsdom */
import { useState } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PublicationReplit } from './PublicationReplit';
import { publicationSelection } from './publication-selection';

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

  it(`never borrows a preview receipt for the same production address in ${language}`, () => {
    const url = 'http://receipt.invalid/';
    const latest = { ...receipt, id: 'latest', url };
    const preview = { ...receipt, id: 'old', url, environment: 'preview' };
    const deployments = [latest, preview];

    const panel = (query: string, verified = true) => (
      <PublicationReplit
        {...props}
        deployments={deployments}
        currentDeployment={publicationSelection(new URLSearchParams(query), deployments, verified)}
      />
    );

    const view = render(panel(''));
    const badge = () => screen.getByTestId('publication-pastille').textContent;

    for (const state of [panel(''), panel('publication=latest&publication=old'), panel('publication=old', false)]) {
      view.rerender(state);
      expect(screen.queryByTestId('publication-encours')).toBeNull();
      expect(badge()).toBe(unknown);
      expect(screen.queryByTestId('publication-etapes')).toBeNull();
      expect(view.container.querySelector('a[href="http://receipt.invalid/"]')).toBeNull();
    }

    view.rerender(panel('publication=latest'));
    expect(heading()).toBe(unknown);
    expect(badge()).toBe(unknown);
    expect(screen.queryByTestId('publication-etapes')).toBeNull();

    view.rerender(panel('publication=old'));
    expect(heading()).toBe(historical);
  });

  it(`selects a version through the control and clears it on an absent result in ${language}`, () => {
    const deployments = [receipt, { ...receipt, id: 'old' }];

    function Panel() {
      const [params, setParams] = useState(new URLSearchParams());

      return (
        <PublicationReplit
          {...props}
          deployments={deployments}
          selectPublication={(publication) => setParams(new URLSearchParams({ publication }))}
          currentDeployment={publicationSelection(params, deployments, true)}
          onRepublier={() => setParams(new URLSearchParams('publication='))}
        />
      );
    }

    render(<Panel />);

    const select = screen.getByRole('combobox');
    expect(screen.queryByTestId('publication-encours')).toBeNull();
    fireEvent.change(select, { target: { value: 'old' } });
    expect(heading()).toBe(historical);
    fireEvent.change(select, { target: { value: 'first' } });
    expect(heading()).toBe(ready);
    fireEvent.click(screen.getByTestId('publication-republier'));
    expect(screen.queryByTestId('publication-encours')).toBeNull();
    expect(screen.getByTestId('publication-pastille').textContent).toBe(unknown);
    expect(screen.queryByTestId('publication-etapes')).toBeNull();
  });

  it(`requires an identified target even after reload in ${language}`, () => {
    const preview = { ...receipt, url: 'http://receipt.invalid/', environment: 'preview' };
    const view = render(<PublicationReplit {...props} deployments={[preview]} />);
    expect(heading()).toBe(ready);

    const badge = () => screen.getByTestId('publication-pastille').textContent;

    for (const environment of [undefined, '', 'PRODUCTION', 'other', 'production']) {
      const row = { ...preview, environment };
      view.rerender(<PublicationReplit {...props} deployments={[row]} currentDeployment={row} />);
      expect(heading()).toBe(unknown);
      expect(badge()).toBe(unknown);
      expect(screen.queryByTestId('publication-etapes')).toBeNull();
    }

    for (const row of [
      { ...receipt, environment: undefined },
      { ...receipt, id: 'other' },
      { ...receipt, environment: 'preview' },
      { ...receipt, provider: 'different' },
      { ...receipt, projectId: 'different' },
      { ...receipt, workspaceId: 'different' },
    ]) {
      view.rerender(<PublicationReplit {...props} deployments={[receipt]} currentDeployment={row} />);
      expect(heading()).toBe(unknown);
      expect(badge()).toBe(unknown);
      expect(screen.queryByTestId('publication-etapes')).toBeNull();
    }
    view.unmount();
    render(<PublicationReplit {...props} deployments={[{ ...preview }]} currentDeployment={{ ...preview }} />);
    expect(heading()).toBe(ready);
  });
}
