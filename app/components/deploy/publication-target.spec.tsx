/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PublicationReplit } from './PublicationReplit';

afterEach(cleanup);

const old = { id: 'preview-old', status: 'READY', environment: 'preview' };
const building = { id: 'build-new', status: 'BUILDING' };
const deployments = [building, old];

describe.each([
  ['fr', 'Ouvrir l’assistant', 'Republier', 'Publier à nouveau', 'Version sélectionnée', 'Publication en cours'],
  ['en', 'Open publish wizard', 'Republish', 'Publish again', 'Selected version', 'Publishing now'],
])('publication target %s', (language, wizard, retry, again, selected, progress) => {
  const props = { deployments, language, ilYA: () => '' };
  it('names the wizard when no receipt is selected', () => {
    const open = vi.fn();
    render(<PublicationReplit {...props} currentDeployment={null} onRepublier={open} />);
    expect(screen.queryByRole('button', { name: retry })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: wizard }));
    expect(open).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('publication-version').textContent).toBe(
      language === 'fr' ? 'Aucun lien confirmé pour cette version.' : 'No link has been confirmed for this version.',
    );
    expect(screen.queryByRole('link', { name: /View app|Ouvrir l’application/ })).toBeNull();
  });
  it('keeps the selected target distinct from the newer build in both views', () => {
    const submit = vi.fn();
    const action = vi.fn();
    render(<PublicationReplit {...props} currentDeployment={old} onRepublier={submit} onAction={action} />);

    const button = screen.getByRole('button', { name: retry });
    const hint = document.getElementById(button.getAttribute('aria-describedby') ?? '');
    expect(hint?.textContent).toContain(selected + ' · ' + old.id);
    expect(hint?.textContent).toContain(progress + ' · ' + building.id);
    fireEvent.click(screen.getByTestId('publication-reglages'));
    expect(screen.queryByRole('button', { name: again })).toBeNull();
    expect(document.body.contains(hint)).toBe(true);
    fireEvent.click(button);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(action).not.toHaveBeenCalled();
  });
  it('keeps the settings path if there is no footer handler', () => {
    const action = vi.fn();
    render(<PublicationReplit {...props} currentDeployment={old} onAction={action} />);
    fireEvent.click(screen.getByTestId('publication-reglages'));
    fireEvent.click(screen.getByRole('button', { name: again }));
    expect(action).toHaveBeenCalledWith('redeploy', old.id);
  });
  it('retains the distinct settings action when the footer is disabled during a build', () => {
    const action = vi.fn();
    render(<PublicationReplit {...props} currentDeployment={building} onRepublier={vi.fn()} onAction={action} />);
    fireEvent.click(screen.getByTestId('publication-reglages'));
    expect((screen.getByRole('button', { name: retry }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: again }));
    expect(action).toHaveBeenCalledWith('redeploy', building.id);
  });
});
