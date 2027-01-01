/** @vitest-environment jsdom */

import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProjectOverviewPanel } from './ProjectOverviewPanel';

let language = 'en';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ i18n: { language, resolvedLanguage: language } }),
}));

afterEach(cleanup);

describe('Project overview workspace metric', () => {
  it.each([
    ['en', 'Workspace', 'Starting', 'Running', 'Stopped', 'Error'],
    ['fr', 'Espace de travail', 'Démarrage', 'En cours', 'Arrêté', 'Erreur'],
  ])('keeps text and accessible name aligned in %s', (locale, title, starting, running, stopped, error) => {
    language = locale;
    const panel = (status: string) => (
      <ProjectOverviewPanel project={{}} data={{ workspace: { status, runtimeMode: 'fixture' } }} />
    );
    const { rerender } = render(panel('RUNNING'));

    for (const [state, label] of [
      ['RUNNING', running],
      ['STOPPED', stopped],
      ['RUNNING', running],
      ['ERROR', error],
      ['STARTING', starting],
    ]) {
      rerender(panel(state));
      const metric = screen.getByRole('group', { name: new RegExp('^' + title + '\\s*: ' + label + '\\. fixture$') });

      expect(within(metric).getByText(label)).toBeTruthy();

      if (state !== 'RUNNING') {
        expect(metric.textContent).not.toContain(running);
      }
    }
  });
});
