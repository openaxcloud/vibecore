/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
    'Réessayer de lancer le projet',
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
  const retryStop = language === 'fr' ? 'Réessayer l’arrêt' : 'Retry stop';

  function mount() {
    render(<DesktopPreviewRunButton projectId="A" language={language} runtimeRunning={false} />);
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
    expect(button.getAttribute('aria-label')).toContain(button.textContent);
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
      workbenchStore.previewStoppedByUser.set(true);
      server.set({ status: 'error', error: 'internal detail' });
      throw new Error('internal detail');
    });
    mount();
    fireEvent.click(screen.getByRole('button', { name: stop }));

    const button = await screen.findByRole('button', { name: retryStop, description: stopFailure, pressed: true });
    expect(button.textContent).toBe(retryStop);
    expect(screen.getByRole('status').textContent).toBe(stopFailure);
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(button);
    expect(workbenchStore.stopPreviewServer).toHaveBeenCalledTimes(2);
    expect(workbenchStore.startPreviewServer).not.toHaveBeenCalled();
  });

  it('shows a retry for an asynchronous preview error even with a running workspace', () => {
    server.set({ status: 'error' });
    render(<DesktopPreviewRunButton projectId="A" language={language} runtimeRunning />);
    expect(screen.getByRole('button', { name: retryLabel, pressed: false }).textContent).toBe(retry);
  });

  it('retries only Stop after remount with an unconfirmed stop and a live process', () => {
    workbenchStore.previewStoppedByUser.set(true);
    server.set({ status: 'error' });
    render(<DesktopPreviewRunButton projectId="A" language={language} runtimeRunning />);
    fireEvent.click(screen.getByRole('button'));
    expect(workbenchStore.startPreviewServer).not.toHaveBeenCalled();
    expect(workbenchStore.stopPreviewServer).toHaveBeenCalledWith({ raison: 'utilisateur' });
  });

  it('preserves a rejected Stop even without a store update', async () => {
    server.set({ status: 'running' });
    vi.mocked(workbenchStore.stopPreviewServer).mockRejectedValueOnce(new Error('failed'));
    mount();
    fireEvent.click(screen.getByRole('button'));
    fireEvent.click(await screen.findByRole('button', { name: retryStop, description: stopFailure }));
    expect(workbenchStore.stopPreviewServer).toHaveBeenCalledTimes(2);
    expect(workbenchStore.startPreviewServer).not.toHaveBeenCalled();
  });

  function deferRun() {
    let reject!: (error: Error) => void;

    const pending = new Promise<string>((_, fail) => {
      reject = fail;
    });
    vi.mocked(workbenchStore.startPreviewServer).mockReturnValueOnce(pending);

    return async () =>
      act(async () => {
        reject(new Error('late'));
      });
  }

  it.each(['project', 'snapshot'])('ignores a late rejection after changing %s', async (change) => {
    const reject = deferRun();
    const { rerender } = render(<DesktopPreviewRunButton projectId="A" language={language} runtimeRunning={false} />);
    fireEvent.click(screen.getByRole('button', { name: run }));

    if (change === 'project') {
      rerender(<DesktopPreviewRunButton projectId="B" language={language} runtimeRunning={false} />);
    } else {
      act(() => server.set({ status: 'idle' }));
    }

    await reject();
    expect(screen.getByRole('status').textContent).toBe('');
    fireEvent.click(screen.getByRole('button', { name: run }));
    expect(workbenchStore.startPreviewServer).toHaveBeenCalledTimes(2);
  });

  it('deduplicates rapid Run clicks while still allowing Stop during startup', async () => {
    const reject = deferRun();
    mount();

    const button = screen.getByRole('button');
    fireEvent.click(button);
    fireEvent.click(button);
    expect(workbenchStore.startPreviewServer).toHaveBeenCalledTimes(1);
    act(() => server.set({ status: 'starting' }));
    fireEvent.click(screen.getByRole('button', { name: stop }));
    expect(workbenchStore.stopPreviewServer).toHaveBeenCalledTimes(1);
    act(() => server.set({ status: 'idle' }));
    await reject();
    expect(screen.getByRole('status').textContent).toBe('');
  });

  it('never issues a command on passive transitions, navigation or unmount', () => {
    const view = render(<DesktopPreviewRunButton projectId="A" language={language} runtimeRunning={false} />);

    for (const status of ['starting', 'running', 'stopping', 'error', 'idle'] as const) {
      act(() => server.set({ status }));
    }
    view.rerender(<DesktopPreviewRunButton projectId="B" language={language} runtimeRunning />);
    view.unmount();
    expect(workbenchStore.startPreviewServer).not.toHaveBeenCalled();
    expect(workbenchStore.stopPreviewServer).not.toHaveBeenCalled();
  });
});
