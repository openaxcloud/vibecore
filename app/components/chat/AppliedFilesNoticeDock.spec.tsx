/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, expect, it, vi } from 'vitest';
import { AgentPatchReviewQueue } from './AgentPatchReviewQueue';
import { createI18nInstance } from '~/lib/i18n/runtime';

vi.mock('./schedule-applied-files-toast', () => ({ scheduleAppliedFilesToast: vi.fn() }));
vi.mock('~/lib/stores/workbench', () => ({ workbenchStore: {} }));
afterEach(cleanup);

it.each([14, 23])('mounts %i confirmed files and unconfirmed save guidance only on explicit inspection', (count) => {
  const host = document.body.appendChild(document.createElement('div'));
  const undo = vi.fn();
  const dismiss = vi.fn();

  const receipt = {
    files: Array.from({ length: count }, (_, i) => 'src/data/' + i + '.ts'),
    onUndoAll: undo,
    onDismissAll: vi.fn(),
  };

  const view = (active: boolean) => (
    <I18nextProvider i18n={createI18nInstance('fr')}>
      <AgentPatchReviewQueue
        conversation
        active={active}
        panelHost={host}
        proposals={[]}
        applied={receipt}
        storageWarning={{
          source: 'storage',
          type: 'error',
          title: 'Enregistrement du projet à vérifier',
          description: 'Gardez le projet ouvert.',
          content: '',
        }}
        onDismissWarning={dismiss}
      />
    </I18nextProvider>
  );

  const ui = render(view(true));
  expect(screen.getByRole('alert').textContent).toMatch(/non confirmé/);
  expect(screen.queryByText(/fichiers appliqués/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Diagnostic avancé' }));
  expect(host.textContent).toContain('Enregistrement du projet à vérifier');
  expect(host.querySelectorAll('li')).toHaveLength(count);
  fireEvent.click(host.querySelector('summary')!);
  fireEvent.click(screen.getByRole('button', { name: 'Tout annuler' }));
  expect(undo).not.toHaveBeenCalled();
  ui.rerender(view(false));
  expect(host.childElementCount).toBe(0);
  ui.rerender(view(true));
  expect(host.childElementCount).toBe(0);
  expect(undo).not.toHaveBeenCalled();
  expect(dismiss).not.toHaveBeenCalled();
  host.remove();
});
