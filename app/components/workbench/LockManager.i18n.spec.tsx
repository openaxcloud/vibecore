/** @vitest-environment jsdom */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  filesGet: vi.fn(),
  unlockFile: vi.fn(),
  unlockFolder: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}));

vi.mock('~/lib/stores/workbench', () => ({
  workbenchStore: {
    files: { get: mocks.filesGet },
    unlockFile: mocks.unlockFile,
    unlockFolder: mocks.unlockFolder,
  },
}));

vi.mock('~/components/ui/use-toast', () => ({
  toast: { error: mocks.toastError, success: mocks.toastSuccess },
}));

import { LockDetails, LockManager } from './LockManager';
import {
  formatLockManagerPlural,
  getLockManagerCopy,
  lockManagerEn,
  lockManagerFr,
} from '~/lib/i18n/catalogs/lock-manager';
import { createI18nInstance } from '~/lib/i18n/runtime';

function withLocale(language: 'en' | 'fr', node: ReactNode) {
  return <I18nextProvider i18n={createI18nInstance(language)}>{node}</I18nextProvider>;
}

beforeEach(() => {
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  mocks.unlockFile.mockReturnValue(true);
  mocks.unlockFolder.mockReturnValue(true);
  mocks.filesGet.mockReturnValue({
    '/home/project/src/customer.ts': { type: 'file', isLocked: true },
    '/home/project/assets': { type: 'folder', isLocked: true },
    '/home/project/src/open.ts': { type: 'file', isLocked: false },
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe('LockManager i18n', () => {
  it('renders filters, counts, selection, and unlock actions in French', async () => {
    const { container } = render(withLocale('fr', <LockManager />));

    const search = screen.getByRole('textbox', { name: 'Rechercher dans les éléments verrouillés' });
    expect(search.getAttribute('placeholder')).toBe('Rechercher…');
    expect(search.className).toContain('h-11');

    const filter = screen.getByRole('combobox', { name: 'Filtrer les éléments verrouillés par type' });
    expect(screen.getByRole('option', { name: 'Tous' })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Fichiers' })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Dossiers' })).toBeTruthy();

    expect(await screen.findByText('src/customer.ts')).toBeTruthy();
    expect(screen.getByText('assets')).toBeTruthy();
    expect(screen.queryByText('src/open.ts')).toBeNull();
    expect(screen.getByText('2 éléments • 0 sélectionné')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Déverrouiller src/customer.ts' }).className).toContain('min-h-11');

    fireEvent.click(screen.getByRole('checkbox', { name: 'src/customer.ts' }));

    const unlockSelected = screen.getByRole('button', { name: 'Déverrouiller la sélection' });
    expect(unlockSelected.getAttribute('title')).toBe('Déverrouiller tous les éléments sélectionnés');
    expect(unlockSelected.className).toContain('whitespace-normal');
    fireEvent.click(unlockSelected);

    expect(mocks.unlockFile).toHaveBeenCalledWith('/home/project/src/customer.ts');
    expect(mocks.toastSuccess).toHaveBeenCalledWith('1 élément sélectionné déverrouillé.');
    expect(screen.queryByText('src/customer.ts')).toBeNull();
    expect(screen.getByText('1 élément • 0 sélectionné')).toBeTruthy();

    fireEvent.change(filter, { target: { value: 'folders' } });
    expect(screen.getByText('assets')).toBeTruthy();
    expect(container.firstElementChild?.className).toContain('min-w-0');
  });

  it('renders the French empty state without a disabled bulk action', async () => {
    mocks.filesGet.mockReturnValue({});
    render(withLocale('fr', <LockManager />));

    expect(await screen.findByText('Aucun élément verrouillé trouvé')).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'Sélectionner tous les éléments' }).hasAttribute('disabled')).toBe(
      true,
    );
    expect(screen.queryByRole('button', { name: 'Déverrouiller la sélection' })).toBeNull();
  });

  it('keeps English fallback and locale-aware plurals', () => {
    const french = getLockManagerCopy('fr');

    expect(getLockManagerCopy('de-DE')['lockManager.unlockSelected']).toBe('Unlock selection');
    expect(
      formatLockManagerPlural('fr', 2, {
        one: french['lockManager.count.items_one'],
        other: french['lockManager.count.items_other'],
      }),
    ).toBe('2 éléments');
  });
});

/**
 * VERROUS-01 — deux contrôles voisins ne doivent pas porter le MÊME mot.
 *
 * Constaté en production le 2026-09-08 (WebKit, iPhone 13, 390 px, thèmes clair
 * et sombre) : le panneau Verrous affiche « Tous » DEUX FOIS, l'un sous l'autre.
 * Ce ne sont pas deux rendus de la même chaîne mais deux contrôles distincts —
 * l'option sélectionnée du filtre par type (`lockManager.filter.all`) et le
 * libellé de la case « tout sélectionner » (`lockManager.selectAll.label`) —
 * auxquels le catalogue donnait le même mot dans les deux langues.
 *
 * Sur un panneau vide la case est `disabled` et se réduit à un mince filet, ce
 * qui fait lire le second « Tous » comme un résidu orphelin.
 *
 * Même classe que BUG-I18N-008 (« Aucun dépôt distant connecté » affiché deux
 * fois dans le panneau Git, depuis deux catalogues au texte identique).
 */
describe('VERROUS-01 — le filtre et la case « tout sélectionner » ne se confondent pas', () => {
  it.each([
    ['en', lockManagerEn],
    ['fr', lockManagerFr],
  ])('%s : les deux libellés visibles diffèrent', (_langue, copy) => {
    /* Témoin : sans lui, une clé renommée rendrait `undefined !== undefined` et le test passerait à vide. */
    expect(copy['lockManager.filter.all'], 'libellé du filtre présent').toBeTruthy();
    expect(copy['lockManager.selectAll.label'], 'libellé de la case présent').toBeTruthy();

    expect(
      copy['lockManager.selectAll.label'],
      'la case « tout sélectionner » reprend le mot du filtre — les deux se lisent comme un doublon',
    ).not.toBe(copy['lockManager.filter.all']);
  });
});

it('retains a rejected unlock and never announces success', async () => {
  mocks.unlockFile.mockReturnValue(false);
  render(withLocale('fr', <LockManager />));
  fireEvent.click(await screen.findByRole('button', { name: 'Déverrouiller src/customer.ts' }));
  expect(mocks.toastSuccess).not.toHaveBeenCalled();
  expect(mocks.toastError).toHaveBeenCalled();
  expect(screen.getByText('src/customer.ts')).toBeTruthy();
});

it('only counts confirmed unlocks and keeps the rejected selection for retry', async () => {
  mocks.unlockFile.mockReturnValue(false);
  mocks.unlockFolder.mockReturnValue(true);
  render(withLocale('fr', <LockManager />));
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Sélectionner tous les éléments' }));
  fireEvent.click(screen.getByRole('button', { name: 'Déverrouiller la sélection' }));
  expect(mocks.toastSuccess).toHaveBeenCalledWith('1 élément sélectionné déverrouillé.');
  expect(mocks.toastError).toHaveBeenCalled();
  expect(screen.getByText('1 élément • 1 sélectionné')).toBeTruthy();
  expect(screen.queryByText('assets')).toBeNull();
});

it('never offers to unlock a selection hidden by a filter', async () => {
  render(withLocale('fr', <LockManager />));
  fireEvent.click(await screen.findByRole('checkbox', { name: 'src/customer.ts' }));
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'folders' } });
  expect(screen.queryByRole('button', { name: 'Déverrouiller la sélection' })).toBeNull();
  expect(screen.getByRole('checkbox', { name: 'Sélectionner tous les éléments' }).getAttribute('aria-checked')).toBe(
    'false',
  );
});

it('shows only supplied metadata and keeps long paths readable', () => {
  render(
    <LockDetails
      language="fr"
      item={{
        path: '/home/project/src/file name.ts',
        type: 'file',
        owner: 'Camille Demo',
        duration: '12 min',
        reason: 'Relecture',
      }}
    />,
  );

  for (const text of [
    'Fichier verrouillé',
    'src/file name.ts',
    'Propriétaire · Camille Demo',
    'Durée · 12 min',
    'Motif · Relecture',
  ]) {
    expect(screen.getByText(text)).toBeTruthy();
  }
});

it('sorts, searches and returns to the complete list without acting', () => {
  render(withLocale('en', <LockManager />));

  const first = () => screen.getAllByRole('listitem')[0].textContent;
  expect(first()).toContain('assets');
  fireEvent.click(screen.getByRole('button', { name: 'Sort by path' }));
  expect(first()).toContain('src/customer.ts');
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'missing' } });
  expect(screen.getByText('No matching locks')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Back to all locks' }));
  expect(screen.getAllByRole('listitem')).toHaveLength(2);
  expect(screen.queryByText(/Owner/)).toBeNull();
});

it('cancels both scopes without any mutation or success', () => {
  vi.mocked(window.confirm).mockReturnValue(false);
  render(withLocale('en', <LockManager />));
  fireEvent.click(screen.getByRole('button', { name: 'Unlock src/customer.ts' }));
  expect(window.confirm).toHaveBeenCalledWith('Unlock src/customer.ts?');
  fireEvent.click(screen.getByRole('checkbox', { name: 'Select all items' }));
  fireEvent.click(screen.getByRole('button', { name: 'Unlock selection' }));
  expect(window.confirm).toHaveBeenCalledWith('Unlock the visible selection (2)?');
  expect(mocks.unlockFile).not.toHaveBeenCalled();
  expect(mocks.unlockFolder).not.toHaveBeenCalled();
  expect(mocks.toastSuccess).not.toHaveBeenCalled();
  expect(screen.getByText('2 items • 2 selected')).toBeTruthy();
});

it.each([
  ['en', 'Could not load locks.', 'Retry', 'Locked by folder lib', 'Locked items', 'Sort by path', 'A to Z', 'Z to A'],
  [
    'fr',
    'Impossible de charger les verrous.',
    'Réessayer',
    'Verrouillé par le dossier lib',
    'Éléments verrouillés',
    'Trier par chemin',
    'A à Z',
    'Z à A',
  ],
] as const)(
  'recovers from read errors and shows inherited locks in %s',
  (language, error, retry, inherited, list, sort, asc, desc) => {
    mocks.filesGet
      .mockImplementationOnce(() => {
        throw new Error('fixture');
      })
      .mockReturnValue({
        '/home/project/lib/a': { type: 'file', isLocked: true, lockedByFolder: '/home/project/lib' },
      });
    render(withLocale(language, <LockManager />));
    expect(screen.getByRole('alert').textContent).toBe(error);
    expect(screen.queryByRole('checkbox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: retry }));
    expect(screen.getByText(inherited)).toBeTruthy();
    expect(screen.getByRole('list', { name: list })).toBeTruthy();

    const button = screen.getByRole('button', { name: sort });
    expect(button.textContent).toBe(asc);
    fireEvent.click(button);
    expect(button.textContent).toBe(desc);
  },
);

it('renders a loading state before the first read', () => {
  expect(renderToString(withLocale('fr', <LockManager />))).toContain('Chargement des verrous…');
  expect(mocks.filesGet).not.toHaveBeenCalled();
});

it('refreshes the displayed source of a lock without changing the item path', () => {
  vi.useFakeTimers();

  try {
    const fixture = { type: 'file', isLocked: true, lockedByFolder: '/home/project/src' };

    mocks.filesGet.mockReturnValue({ '/home/project/src/lib/item.ts': fixture });
    render(withLocale('fr', <LockManager />));
    expect(screen.getByText('Verrouillé par le dossier src')).toBeTruthy();
    fixture.lockedByFolder = '/home/project/src/lib';
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(screen.getByText('Verrouillé par le dossier src/lib')).toBeTruthy();
    expect(mocks.unlockFile).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it('preserves repeated spaces in the displayed path and its source folder', () => {
  const { container } = render(
    <LockDetails language="en" item={{ path: 'a  b.ts', type: 'file', lockedByFolder: 'src  test' }} />,
  );

  expect(container.firstElementChild?.textContent).toContain('a  b.ts');
  expect(container.firstElementChild?.textContent).toContain('Locked by folder src  test');
  expect(getComputedStyle(container.firstElementChild!).whiteSpace).toBe('pre-wrap');
});

it.each(['row', 'selection'])('refreshes inherited locks immediately after a folder unlock via %s', (scope) => {
  const folder = '/home/project/demo';
  const keep = { '/home/project/keep.ts': { type: 'file', isLocked: true } };
  mocks.filesGet.mockReturnValue({
    ...keep,
    [folder]: { type: 'folder', isLocked: true },
    [folder + '/a.ts']: { type: 'file', isLocked: true, lockedByFolder: folder },
  });
  render(withLocale('en', <LockManager />));
  expect(screen.getByText('demo/a.ts')).toBeTruthy();
  mocks.filesGet.mockReturnValue(keep);

  if (scope === 'selection') {
    fireEvent.click(screen.getByRole('checkbox', { name: 'demo' }));
    fireEvent.click(screen.getByRole('button', { name: 'Unlock selection' }));
  } else {
    fireEvent.click(screen.getByRole('button', { name: 'Unlock demo' }));
  }

  expect(mocks.unlockFolder).toHaveBeenCalledWith(folder);
  expect(mocks.unlockFile).not.toHaveBeenCalled();
  expect(screen.queryByText('demo/a.ts')).toBeNull();
  expect(screen.getByText('keep.ts')).toBeTruthy();
});

it.each(['fr', 'en'] as const)('searches only the displayed paths in %s', (language) => {
  mocks.filesGet.mockReturnValue({
    '/home/project/src/ProjectNotes.ts': { type: 'file', isLocked: true },
    '/home/project/src/menu.ts': { type: 'file', isLocked: true },
    '/home/project/src/projectFree.ts': { type: 'file', isLocked: false },
  });
  render(withLocale(language, <LockManager />));
  expect(screen.getAllByRole('listitem')).toHaveLength(2);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'project' } });
  expect(screen.getByText('src/ProjectNotes.ts')).toBeTruthy();
  expect(screen.queryByText('src/menu.ts')).toBeNull();
  expect(screen.queryByText('src/projectFree.ts')).toBeNull();
});
