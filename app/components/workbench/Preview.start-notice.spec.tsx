/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { atom } from 'nanostores';
import { toast } from 'react-toastify';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Preview } from './Preview';
import { workbenchStore } from '~/lib/stores/workbench';

vi.mock('~/lib/stores/workbench', () => ({
  workbenchStore: {
    previewStoppedByUser: atom(false),
    previews: atom([]),
    workspaceLoading: atom(false),
    workspaceStatus: atom(undefined),
    workspaceLogs: atom([]),
    workspaceError: atom(undefined),
    files: atom({}),
    previewServerState: atom({ status: 'idle', command: 'npm run dev' }),
    refreshRuntimePorts: vi.fn().mockResolvedValue(undefined),
    isPreviewServerStarting: () => false,
    startPreviewServer: vi.fn().mockResolvedValue('npm run dev'),
    restartPreviewServer: vi.fn().mockResolvedValue('npm run dev'),
    reinstallDependencies: vi.fn().mockResolvedValue('npm run dev'),
  },
}));
vi.mock('react-toastify', () => ({ toast: { info: vi.fn(), error: vi.fn() } }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({ i18n: { language: 'en' }, t: (key: string) => key }),
}));
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  workbenchStore.previewStoppedByUser.set(false);
  workbenchStore.previews.set([]);
  workbenchStore.workspaceStatus.set(undefined);
  workbenchStore.workspaceLoading.set(false);
  workbenchStore.previewServerState.set({ status: 'idle', command: 'npm run dev' });
  vi.mocked(workbenchStore.startPreviewServer).mockResolvedValue('npm run dev');
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
it('shows the inline command on start and automatic retry without a toast', async () => {
  const view = render(<Preview setSelectedElement={() => undefined} />);
  await act(async () => {
    await Promise.resolve();
  });
  expect(workbenchStore.startPreviewServer).toHaveBeenCalledTimes(1);
  expect(view.container.textContent).toContain('idePanels.preview.startingCommand');
  expect(toast.info).not.toHaveBeenCalled();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2500);
  });
  expect(workbenchStore.startPreviewServer).toHaveBeenCalledTimes(2);
  expect(toast.info).not.toHaveBeenCalled();
  expect(view.container.textContent).toContain('idePanels.preview.startingCommand');
});
it('shows a transient failure inline until a successful retry replaces it without a toast', async () => {
  vi.mocked(workbenchStore.startPreviewServer).mockRejectedValueOnce(new Error('Remote runtime request failed: 502'));

  const view = render(<Preview setSelectedElement={() => undefined} />);
  await act(async () => {
    await Promise.resolve();
  });
  expect(workbenchStore.startPreviewServer).toHaveBeenCalledTimes(1);
  expect(toast.info).not.toHaveBeenCalled();
  expect(view.container.textContent).toContain('idePanels.preview.startFailed');
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2499);
  });

  const overlay = view.getByTestId('preview-loading-overlay');
  expect(overlay.textContent).toContain('idePanels.preview.preparing…');
  expect(overlay.textContent).toContain('idePanels.preview.startFailed');
  expect(overlay.querySelector('[aria-valuenow]')).toBeNull();
  expect(workbenchStore.startPreviewServer).toHaveBeenCalledTimes(1);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(workbenchStore.startPreviewServer).toHaveBeenCalledTimes(2);
  expect(toast.info).not.toHaveBeenCalled();
  expect(view.container.textContent).toContain('idePanels.preview.startingCommand');
  expect(view.container.textContent).not.toContain('idePanels.preview.startFailed');
});

it('keeps repeated transient failures visible on retry without a start toast', async () => {
  vi.mocked(workbenchStore.startPreviewServer).mockRejectedValue(new Error('Remote runtime request failed: 502'));

  const view = render(<Preview setSelectedElement={() => undefined} />);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2500);
  });
  expect(workbenchStore.startPreviewServer).toHaveBeenCalledTimes(2);
  expect(view.container.textContent).toContain('idePanels.preview.startFailed');
  expect(view.container.textContent).not.toContain('idePanels.preview.startingCommand');
  expect(toast.info).not.toHaveBeenCalled();
});

it('does not announce a pending start after switching projects A → B → A', async () => {
  let finish!: (label: string) => void;
  vi.mocked(workbenchStore.startPreviewServer).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );

  workbenchStore.workspaceStatus.set({ id: 'A', status: 'starting' } as never);

  const preview = (id: string) => <Preview projectId={id} setSelectedElement={() => undefined} />;
  const view = render(preview('A'));
  expect(workbenchStore.startPreviewServer).toHaveBeenCalledTimes(1);
  view.rerender(preview('B'));
  view.rerender(preview('A'));
  expect(workbenchStore.startPreviewServer).toHaveBeenCalledTimes(1);
  await act(async () => {
    finish('npm run dev');
  });
  expect(toast.info).not.toHaveBeenCalled();
});

it('does not announce an automatic start that resolves after unmount', async () => {
  const view = render(<Preview setSelectedElement={() => undefined} />);
  expect(workbenchStore.startPreviewServer).toHaveBeenCalledTimes(1);
  view.unmount();
  await act(async () => {
    await Promise.resolve();
  });
  expect(toast.info).not.toHaveBeenCalled();
});

it('keeps an intentional stop idle across automatic recovery timers and requires an explicit Run', async () => {
  workbenchStore.previewStoppedByUser.set(true);

  const view = render(<Preview setSelectedElement={() => undefined} />);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  expect(workbenchStore.startPreviewServer).not.toHaveBeenCalled();
  expect(workbenchStore.reinstallDependencies).not.toHaveBeenCalled();
  expect(view.getByTestId('preview-not-running-state').textContent).toContain('idePanels.preview.userStopped');
  expect(view.queryByTestId('preview-iframe')).toBeNull();
  fireEvent.click(view.getByRole('button', { name: 'idePanels.preview.runPreview' }));
  expect(workbenchStore.restartPreviewServer).toHaveBeenCalledWith({ intent: 'user' });
});

it('does not announce or display a late automatic start after Stop during its await', async () => {
  let finish!: (label: string) => void;
  vi.mocked(workbenchStore.startPreviewServer).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );

  const view = render(<Preview setSelectedElement={() => undefined} />);
  await act(async () => {
    await Promise.resolve();
  });
  expect(workbenchStore.startPreviewServer).toHaveBeenCalledTimes(1);
  await act(async () => {
    workbenchStore.previewStoppedByUser.set(true);
  });
  await act(async () => {
    finish('npm run dev');
    await vi.advanceTimersByTimeAsync(30_000);
  });
  expect(workbenchStore.startPreviewServer).toHaveBeenCalledTimes(1);
  expect(toast.info).not.toHaveBeenCalled();
  expect(view.getByTestId('preview-not-running-state')).toBeTruthy();
  expect(view.container.textContent).not.toContain('idePanels.preview.startingCommand');
});

it('marks the reinstall button as explicit user intent while automatic reinstall remains blocked', async () => {
  workbenchStore.previewStoppedByUser.set(true);

  const view = render(<Preview setSelectedElement={() => undefined} />);
  fireEvent.click(view.getByRole('button', { name: 'idePanels.preview.reinstallDependencies' }));
  expect(workbenchStore.reinstallDependencies).toHaveBeenCalledWith({ intent: 'user' });
});

it('removes a retained not-ready iframe after confirmed Stop and ignores its pending reload', async () => {
  workbenchStore.previews.set([{ port: 5173, ready: false, baseUrl: 'https://fixture.invalid' }]);

  const view = render(<Preview setSelectedElement={() => undefined} />);
  await act(async () => {
    await Promise.resolve();
  });

  const frame = view.getByTestId('preview-iframe');
  fireEvent.load(frame);
  await act(async () => {
    workbenchStore.previewStoppedByUser.set(true);
  });
  expect(view.queryByTestId('preview-iframe')).toBeNull();
  expect(view.getByTestId('preview-not-running-state')).toBeTruthy();

  const calls = vi.mocked(workbenchStore.refreshRuntimePorts).mock.calls.length;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10_000);
  });
  expect(workbenchStore.refreshRuntimePorts).toHaveBeenCalledTimes(calls);
  expect(view.container.textContent).not.toContain('idePanels.preview.serverStartingRetry');
});

it('preserves a pending Stop and exposes a failed kill rather than claiming a confirmed idle preview', async () => {
  workbenchStore.previewStoppedByUser.set(true);
  workbenchStore.previews.set([{ port: 5173, ready: false, baseUrl: 'https://fixture.invalid' }]);
  workbenchStore.previewServerState.set({ status: 'stopping' });

  const view = render(<Preview setSelectedElement={() => undefined} />);
  expect(view.queryByTestId('preview-iframe')).toBeNull();
  expect((view.getByRole('button', { name: 'Stopping' }) as HTMLButtonElement).disabled).toBe(true);
  await act(async () => {
    workbenchStore.previewServerState.set({ status: 'error', error: 'Fixture kill not confirmed' });
  });
  expect(view.container.textContent).toContain('Fixture kill not confirmed');
  expect((view.getByRole('button', { name: 'idePanels.preview.runPreview' }) as HTMLButtonElement).disabled).toBe(
    false,
  );
});
it('offers Run after reload with stored Stop even if workspace provisioning reports starting', async () => {
  workbenchStore.previewStoppedByUser.set(true);
  workbenchStore.workspaceLoading.set(true);
  workbenchStore.workspaceStatus.set({ id: 'fixture', status: 'starting' } as never);

  const view = render(<Preview projectId="fixture" setSelectedElement={() => undefined} />);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10_000);
  });
  expect(workbenchStore.startPreviewServer).not.toHaveBeenCalled();
  expect(view.queryByTestId('preview-iframe')).toBeNull();
  expect((view.getByRole('button', { name: 'idePanels.preview.runPreview' }) as HTMLButtonElement).disabled).toBe(
    false,
  );
});

it.each(['running', 'starting'] as const)(
  'does not revive an iframe from a previous project %s state after stored Stop',
  async (status) => {
    workbenchStore.previewStoppedByUser.set(true);
    workbenchStore.previewServerState.set({ status });
    workbenchStore.previews.set([{ port: 5173, ready: true, baseUrl: 'https://fixture.invalid' }]);

    const view = render(<Preview setSelectedElement={() => undefined} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(view.queryByTestId('preview-iframe')).toBeNull();
    expect(view.getByTestId('preview-not-running-state')).toBeTruthy();
    expect(workbenchStore.startPreviewServer).not.toHaveBeenCalled();
    expect(workbenchStore.refreshRuntimePorts).not.toHaveBeenCalled();
  },
);

it('shows a toolbar Run failure and clears the error when the runtime retries', async () => {
  const view = render(<Preview autoStart={false} setSelectedElement={() => undefined} />);
  await act(async () => {
    workbenchStore.previewServerState.set({ status: 'error', error: 'Workspace startup failed' });
  });
  expect(view.getByTestId('preview-not-running-state').textContent).toContain('Workspace startup failed');
  await act(async () => {
    workbenchStore.previewServerState.set({ status: 'starting' });
  });
  expect(view.container.textContent).not.toContain('Workspace startup failed');
});

it('stops after a refusal, including the running workspace reopen path, and allows one explicit retry', async () => {
  workbenchStore.workspaceStatus.set({ id: 'fixture', status: 'running' } as never);
  vi.mocked(workbenchStore.startPreviewServer).mockRejectedValue(new Error('Start denied'));
  vi.mocked(workbenchStore.restartPreviewServer).mockRejectedValueOnce(new Error('Start denied'));

  const view = render(<Preview projectId="fixture" setSelectedElement={() => undefined} />);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(310000);
  });
  expect(workbenchStore.startPreviewServer).toHaveBeenCalledTimes(1);
  expect(view.getByTestId('preview-not-running-state').textContent).toContain('idePanels.preview.startFailed');
  fireEvent.click(view.getByRole('button', { name: 'idePanels.preview.runPreview' }));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(310000);
  });
  expect(workbenchStore.startPreviewServer).toHaveBeenCalledTimes(1);
  expect(workbenchStore.restartPreviewServer).toHaveBeenCalledTimes(1);
  expect(workbenchStore.reinstallDependencies).not.toHaveBeenCalled();
  expect(view.getByTestId('preview-not-running-state').textContent).toContain('idePanels.preview.restartFailed');
});

it('keeps a pending start singular past five minutes, including when the store flag is still false', async () => {
  let finish!: (label: string) => void;
  vi.mocked(workbenchStore.startPreviewServer).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );

  const view = render(<Preview setSelectedElement={() => undefined} />);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(365000);
  });
  expect(workbenchStore.startPreviewServer).toHaveBeenCalledTimes(1);
  expect(workbenchStore.reinstallDependencies).not.toHaveBeenCalled();
  expect(view.container.textContent).toContain('idePanels.preview.startPending');
  expect(view.queryByTestId('preview-demarrage-relancer')).toBeNull();
  await act(async () => {
    finish('npm run dev');
    await vi.advanceTimersByTimeAsync(3000);
  });
  expect(view.getByTestId('preview-not-running-state').textContent).toContain('idePanels.preview.noPort');
  expect(workbenchStore.startPreviewServer).toHaveBeenCalledTimes(1);
});

it('halts the boot timer when the command fails after its start promise resolved', async () => {
  const view = render(<Preview setSelectedElement={() => undefined} />);
  await act(async () => {
    await Promise.resolve();
  });
  act(() => workbenchStore.previewServerState.set({ status: 'error', error: 'Start denied' }));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(310000);
  });
  expect(workbenchStore.startPreviewServer).toHaveBeenCalledTimes(1);
  expect(view.getByTestId('preview-not-running-state').textContent).toContain('Start denied');
  expect((view.getByRole('button', { name: 'idePanels.preview.runPreview' }) as HTMLButtonElement).disabled).toBe(
    false,
  );
});
