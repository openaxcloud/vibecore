/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DesktopPreviewRunButton } from './DesktopPreviewRunButton';
import { workbenchStore } from '~/lib/stores/workbench';

vi.mock('~/lib/stores/workbench', async () => {
  const { atom } = await import('nanostores');

  return {
    workbenchStore: {
      previewServerState: atom({ status: 'idle' }),
      previewStoppedByUser: atom(false),
      startPreviewServer: vi.fn(),
      stopPreviewServer: vi.fn(),
    },
  };
});

const server = workbenchStore.previewServerState;

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  server.set({ status: 'idle' });
  workbenchStore.previewStoppedByUser.set(false);
});

describe.each([
  [
    'fr',
    'Exécuter',
    'Arrêter l’aperçu',
    'Arrêt du projet',
    'Réessayer',
    'Relancer le projet',
    'Impossible de démarrer l’aperçu',
    'Impossible d’arrêter l’aperçu',
  ],
  [
    'en',
    'Run',
    'Stop preview',
    'Stopping project',
    'Retry',
    'Retry run',
    'Failed to start preview',
    'Failed to stop preview',
  ],
])('DesktopPreviewRunButton (%s)', (language, run, stop, stopping, retry, retryLabel, startFailure, stopFailure) => {
  function mount() {
    render(<DesktopPreviewRunButton language={language} runtimeRunning={false} />);
  }

  it('allows Stop during startup and disables the control only while stopping', async () => {
    server.set({ status: 'starting' });
    vi.mocked(workbenchStore.stopPreviewServer).mockImplementationOnce(async () => {
      server.set({ status: 'stopping' });
      return 1;
    });
    mount();

    const button = screen.getByRole('button', { name: stop, pressed: true, busy: true });
    fireEvent.click(button);
    expect(workbenchStore.stopPreviewServer).toHaveBeenCalledWith({ raison: 'utilisateur' });
    expect(
      (await screen.findByRole('button', { name: stopping, pressed: true, busy: true })).hasAttribute('disabled'),
    ).toBe(true);
    fireEvent.click(button);
    expect(workbenchStore.stopPreviewServer).toHaveBeenCalledTimes(1);
  });

  it('announces a rejected Run even without a store update, and clears it on retry', async () => {
    vi.mocked(workbenchStore.startPreviewServer)
      .mockRejectedValueOnce(new Error('internal detail'))
      .mockImplementationOnce(async () => {
        server.set({ status: 'running' });
        return 'ok';
      });
    mount();
    fireEvent.click(screen.getByRole('button', { name: run, pressed: false }));

    const button = await screen.findByRole('button', { name: retryLabel, description: startFailure });
    expect(button.textContent).toBe(retry);
    expect(button.title).toBe(startFailure);
    expect(screen.getByRole('status').textContent).toBe(startFailure);
    expect(document.body.textContent).not.toContain('internal detail');
    fireEvent.click(button);
    expect(workbenchStore.startPreviewServer).toHaveBeenCalledTimes(2);
    expect(workbenchStore.startPreviewServer).toHaveBeenLastCalledWith({ intent: 'user' });
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe(''));
    expect(screen.getByRole('button', { name: stop, pressed: true }).hasAttribute('aria-busy')).toBe(false);
  });

  it('distinguishes a failed Stop from a failed start', async () => {
    server.set({ status: 'running' });
    vi.mocked(workbenchStore.stopPreviewServer).mockImplementationOnce(async () => {
      server.set({ status: 'error', error: 'internal detail' });
      throw new Error('internal detail');
    });
    mount();
    fireEvent.click(screen.getByRole('button', { name: stop }));
    expect(await screen.findByRole('button', { name: retryLabel, description: stopFailure })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe(stopFailure);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows a retry for an asynchronous preview error even with a running workspace', () => {
    server.set({ status: 'error' });
    render(<DesktopPreviewRunButton language={language} runtimeRunning />);
    expect(screen.getByRole('button', { name: retryLabel, pressed: false }).textContent).toBe(retry);
  });
});
