/**
 * @vitest-environment jsdom
 */

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  __resetProductTourServerCache,
  PRODUCT_TOUR_PREFERENCE_KEY,
  PRODUCT_TOUR_STORAGE_KEY,
  ProductTour,
  persistProductTourProgress,
  readProductTourProgress,
} from './ProductTour';

beforeEach(() => {
  window.localStorage.clear();
  __resetProductTourServerCache();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.querySelectorAll('[data-vc-tour-active]').forEach((element) => {
    element.removeAttribute('data-vc-tour-active');
  });
  document.querySelectorAll('[data-vc-tour-fixture]').forEach((element) => element.remove());
});

describe('ProductTour', () => {
  it('leaves creation clear until Help is used and never replays a previous visit', async () => {
    const { rerender } = render(<ProductTour manualOnly restartToken={0} />);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(readProductTourProgress(window.localStorage).status).toBe('new');

    rerender(<ProductTour manualOnly restartToken={1} />);

    const dialog = await screen.findByRole('dialog');
    expect(dialog.contains(document.activeElement)).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(readProductTourProgress(window.localStorage)).toEqual({ status: 'dismissed', step: 1 });
    rerender(<ProductTour manualOnly key="return" restartToken={1} />);
    expect(screen.queryByRole('dialog')).toBeNull();
    rerender(<ProductTour manualOnly key="return" restartToken={2} />);
    expect(await screen.findByRole('dialog', { name: 'Build from a prompt' })).toBeTruthy();
  });

  it('opens on first use, preserves progress, and resumes from the help action', async () => {
    const { rerender } = render(<ProductTour restartToken={0} />);

    expect(await screen.findByRole('dialog', { name: 'Navigate your workspace' })).toBeTruthy();
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('1');

    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByRole('heading', { name: 'Build from a prompt' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(readProductTourProgress(window.localStorage)).toEqual({ status: 'dismissed', step: 1 });

    rerender(<ProductTour restartToken={1} />);
    expect(await screen.findByRole('dialog', { name: 'Build from a prompt' })).toBeTruthy();
  });

  it('finishes without blocking later visits', async () => {
    persistProductTourProgress(window.localStorage, { status: 'in_progress', step: 3 });
    render(<ProductTour restartToken={0} />);

    expect(await screen.findByRole('dialog', { name: 'Return whenever you need it' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Finish' }));

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(readProductTourProgress(window.localStorage)).toEqual({ status: 'completed', step: 0 });
  });

  it('dismisses with Escape and keeps every control touch-friendly', async () => {
    render(<ProductTour restartToken={0} />);

    expect(await screen.findByRole('dialog')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Close guided tour' }).className).toContain('h-[44px]');
    expect(screen.getByRole('button', { name: 'Back' }).className).toContain('min-h-[44px]');

    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(readProductTourProgress(window.localStorage).status).toBe('dismissed');
  });

  /*
   * BUG-UX-TOUR-PUBLIC-401 — `AppShell` monte le tour sur des pages
   * volontairement publiques (`/invitations/accept` via `EnterpriseFormPage`,
   * les coques d'erreur de `root`). `/api/user/preferences` y répond 401 et le
   * NAVIGATEUR journalise l'erreur — que `response.ok ? … : undefined` ne peut
   * pas masquer — ce que l'audit live EN/FR rejette. Sans session, le tour doit
   * donc rester strictement localStorage-only : ZÉRO requête.
   */
  it('émet zéro requête réseau sans session authentifiée (BUG-UX-TOUR-PUBLIC-401)', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    render(<ProductTour restartToken={0} />);

    // Le tour s'ouvre bien : c'est la SYNCHRO qui est désactivée, pas la fonctionnalité.
    expect(await screen.findByRole('dialog', { name: 'Navigate your workspace' })).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('émet zéro requête réseau à la sortie du tour sans session (BUG-UX-TOUR-PUBLIC-401)', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    render(<ProductTour restartToken={0} />);

    expect(await screen.findByRole('dialog', { name: 'Navigate your workspace' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    // Le verdict est bien conservé — localement, et sans PATCH.
    expect(readProductTourProgress(window.localStorage).status).toBe('dismissed');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('stays closed when the backend recorded a dismissal, even with an empty localStorage (BUG-UX-TOUR-REAPPEARS)', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        preferences: { [PRODUCT_TOUR_PREFERENCE_KEY]: { version: 1, status: 'dismissed', step: 1 } },
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<ProductTour restartToken={0} serverSync />);

    // The backend verdict wins and heals the local cache.
    await waitFor(() => expect(readProductTourProgress(window.localStorage)).toEqual({ status: 'dismissed', step: 1 }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/user/preferences',
      expect.objectContaining({ headers: expect.anything() }),
    );
  });

  it('pushes Not now to the backend so the dismissal survives a broken localStorage (BUG-UX-TOUR-REAPPEARS)', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ preferences: {} }) });
    vi.stubGlobal('fetch', fetchMock);

    // Simulate Avi's saturated storage: every write throws QuotaExceededError.
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });

    const first = render(<ProductTour restartToken={0} serverSync />);

    expect(await screen.findByRole('dialog', { name: 'Navigate your workspace' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(screen.queryByRole('dialog')).toBeNull();

    const patchCall = fetchMock.mock.calls.find(([, init]) => (init as RequestInit | undefined)?.method === 'PATCH');

    expect(patchCall).toBeTruthy();
    expect(patchCall?.[0]).toBe('/api/user/preferences');
    expect(JSON.parse(String((patchCall?.[1] as RequestInit).body))).toEqual({
      preferences: { [PRODUCT_TOUR_PREFERENCE_KEY]: { version: 1, status: 'dismissed', step: 0 } },
    });

    // A later mount in the same page load (localStorage still broken) must NOT reopen the tour.
    first.unmount();
    render(<ProductTour restartToken={0} />);

    // Let the memoized server verdict resolve, then confirm the tour stayed closed.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('recovers from invalid or unavailable persistence', () => {
    window.localStorage.setItem(PRODUCT_TOUR_STORAGE_KEY, '{invalid');
    expect(readProductTourProgress(window.localStorage)).toEqual({ status: 'new', step: 0 });
    expect(readProductTourProgress(null)).toEqual({ status: 'new', step: 0 });
  });

  it('moves the active target to the visible mobile menu when the responsive layout changes', async () => {
    persistProductTourProgress(window.localStorage, { status: 'in_progress', step: 1 });

    const fixture = document.createElement('div');
    const navigation = document.createElement('button');
    const drawer = document.createElement('div');
    const createProject = document.createElement('a');
    const visibleRect = { bottom: 44, height: 44, left: 0, right: 44, top: 0, width: 44, x: 0, y: 0 } as DOMRect;

    fixture.dataset.vcTourFixture = 'true';
    navigation.dataset.vcTourTarget = 'navigation';
    navigation.getBoundingClientRect = () => visibleRect;
    createProject.dataset.vcTourTarget = 'create-project';
    createProject.getBoundingClientRect = () => visibleRect;
    drawer.append(createProject);
    fixture.append(navigation, drawer);
    document.body.append(fixture);

    render(<ProductTour restartToken={0} />);

    expect(await screen.findByRole('dialog', { name: 'Build from a prompt' })).toBeTruthy();
    expect(createProject.getAttribute('data-vc-tour-active')).toBe('true');

    drawer.setAttribute('aria-hidden', 'true');
    fireEvent.resize(window);

    await waitFor(() => expect(navigation.getAttribute('data-vc-tour-active')).toBe('true'));
    expect(createProject.hasAttribute('data-vc-tour-active')).toBe(false);
  });
});
