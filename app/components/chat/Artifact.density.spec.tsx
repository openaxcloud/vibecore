// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * AGENT-MOBILE-04/09, point 1 — la liste d'actions d'un artefact, telle qu'elle
 * est RENDUE : ce spec lit le DOM, pas le source.
 *
 * Le pendant stylistique (`app/styles/agent-action-list-density.spec.ts`) fige
 * les règles ; celui-ci garantit que les éléments rendus portent bien les
 * classes que ces règles ciblent — sinon une règle juste ne s'applique à rien.
 */

const { actionsStore, artifactsStore, currentViewStore, showWorkbenchStore } = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- Vitest mock state must be created in the hoisted closure.
  const { atom, map } = require('nanostores') as typeof import('nanostores');

  return {
    actionsStore: map<Record<string, Record<string, unknown>>>({}),
    artifactsStore: map<Record<string, Record<string, unknown>>>({}),
    currentViewStore: atom<'code' | 'diff' | 'preview'>('code'),
    showWorkbenchStore: atom(false),
  };
});

vi.mock('shiki', () => ({
  createHighlighter: vi.fn(async () => ({
    codeToHtml: (code: string) => `<pre><code>${code}</code></pre>`,
  })),
}));

vi.mock('~/lib/stores/theme', async () => {
  const { atom } = await vi.importActual<typeof import('nanostores')>('nanostores');

  return { themeStore: atom('light') };
});

vi.mock('~/lib/stores/workbench', () => ({
  workbenchStore: {
    artifacts: artifactsStore,
    currentView: currentViewStore,
    showWorkbench: showWorkbenchStore,
    setSelectedFile: vi.fn(),
  },
}));

import { Artifact } from './Artifact';
import { createI18nInstance } from '~/lib/i18n/runtime';

function renderNovaMarket() {
  actionsStore.set({
    'package.json': { type: 'file', filePath: 'package.json', content: '{}', status: 'complete' },
    'src/types.ts': { type: 'file', filePath: 'src/types.ts', content: '', status: 'complete' },
    'src/data/catalog.ts': { type: 'file', filePath: 'src/data/catalog.ts', content: '', status: 'running' },
  });
  artifactsStore.set({
    'nova-market': {
      id: 'nova-market',
      title: 'Nova Market',
      type: 'regular',
      closed: false,
      runner: { actions: actionsStore },
    },
  });

  const result = render(
    <I18nextProvider i18n={createI18nInstance('fr')}>
      <Artifact artifactId="nova-market" messageId="assistant-message" />
    </I18nextProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Afficher les actions' }));

  return result;
}

describe('<Artifact /> — densité de la liste d’actions', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'scrollTo', { configurable: true, value: vi.fn() });
    actionsStore.set({});
    artifactsStore.set({});
    currentViewStore.set('code');
    showWorkbenchStore.set(false);
  });

  afterEach(cleanup);

  it('rend chaque ligne dans une liste espacée en pixels, sans plancher rem de 44px dans le flux', () => {
    const { container } = renderNovaMarket();
    const liste = container.querySelector('ul.bolt-action-list');

    expect(liste, 'la liste ne porte pas bolt-action-list').not.toBeNull();
    expect(liste!.className).not.toMatch(/space-y-/);

    const lignes = container.querySelectorAll('.bolt-action-row');
    expect(lignes).toHaveLength(3);

    for (const ligne of lignes) {
      // Le repli <details> d'une commande shell est hors sujet : ici, que des fichiers.
      expect(ligne.querySelector('[class*="min-h-11"]')).toBeNull();
    }
  });

  it('garde une cible tactile sur chaque fichier et peint le chemin sur le `code`', () => {
    const { container } = renderNovaMarket();

    const bouton = container.querySelector<HTMLButtonElement>('.bolt-action-row button.bolt-action-target');
    expect(bouton, 'le bouton du fichier ne porte pas bolt-action-target').not.toBeNull();
    expect(bouton!.getAttribute('aria-label')).toContain('package.json');
    expect(bouton!.className).not.toContain('bg-bolt-elements-artifacts-inlineCode-background');

    const code = bouton!.querySelector('code');
    expect(code?.className).toContain('bolt-action-file-path');
    expect(code?.className).toContain('bg-bolt-elements-artifacts-inlineCode-background');
    expect(code?.textContent).toBe('package.json');
  });

  it('met la pastille de statut sur la classe que la feuille ramène au jeton du code', () => {
    const { container } = renderNovaMarket();

    const pastilles = [...container.querySelectorAll('.bolt-action-row .bolt-action-status')];
    const textes = pastilles.map((p) => p.textContent);

    expect(textes).toEqual(['Terminé', 'Terminé', 'En cours']);
  });
});

it('keeps build actions and recovery available without showing a technical title by default', () => {
  const data = {
    id: 'test',
    title: 'src/components/App.tsx',
    type: 'regular',
    closed: true,
    runner: { actions: actionsStore },
  };
  artifactsStore.set({ test: data });
  actionsStore.set({ task: { type: 'shell', content: 'npm run build', status: 'running' } });

  const { container } = render(
    <I18nextProvider i18n={createI18nInstance('fr')}>
      <Artifact artifactId="test" messageId="m" projectBuild />
    </I18nextProvider>,
  );
  expect(screen.getByTestId('project-activity').textContent).toContain('Vérification');

  const details = container.querySelector('details')!;
  expect(details.open).toBe(false);
  expect(details.textContent).toContain('App.tsx');
  fireEvent.click(details.querySelector('summary')!);
  expect(details.open).toBe(true);
  cleanup();
});

it.each([
  ['pending', 'shell', 'preparing'],
  ['running', 'shell', 'building'],
  ['running', 'start', 'preview'],
  ['complete', 'start', 'unverified'],
  ['failed', 'shell', 'failed'],
  ['aborted', 'shell', 'stopped'],
])('projects %s %s as %s without claiming a new preview', (status, type, phase) => {
  artifactsStore.set({ test: { id: 'test', type: 'regular', closed: true, runner: { actions: actionsStore } } });
  actionsStore.set({ task: { type, content: 'npm run dev', status } });
  render(
    <I18nextProvider i18n={createI18nInstance('en')}>
      <Artifact artifactId="test" messageId="m" projectBuild />
    </I18nextProvider>,
  );
  expect(screen.getByTestId('project-activity').getAttribute('data-phase')).toBe(phase);
  cleanup();
});

it.each([
  ['en', 'Preview unverified for this version'],
  ['fr', 'Aperçu non vérifié pour cette version'],
] as const)('keeps completed start actions unverified in the %s project details', (language, label) => {
  artifactsStore.set({ test: { id: 'test', type: 'regular', closed: true, runner: { actions: actionsStore } } });
  actionsStore.set({
    start: { type: 'start', status: 'complete', content: 'npm run dev' },
    edit: { type: 'file', status: 'complete', filePath: 'src/App.tsx' },
  });

  const { container } = render(
    <I18nextProvider i18n={createI18nInstance(language)}>
      <Artifact artifactId="test" messageId="m" projectBuild />
    </I18nextProvider>,
  );

  try {
    fireEvent.click(container.querySelector('summary')!);

    const [start, edit] = container.querySelectorAll('.bolt-action-row');
    expect(start.querySelector('.bolt-action-status')?.textContent).toBe(label);
    expect(start.querySelector('[role="status"]')?.getAttribute('aria-label')).toBe(label);
    expect(start.querySelector('.i-ph\\:check')).toBeNull();
    expect(edit.querySelector('.i-ph\\:check')).not.toBeNull();
    expect(screen.getByTestId('project-activity').getAttribute('data-phase')).toBe('unverified');
  } finally {
    cleanup();
  }
});
