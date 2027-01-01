/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { atom } from 'nanostores';
import { toast } from 'react-toastify';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Preview } from './Preview';
import { idePanelsEn, idePanelsFr } from '~/lib/i18n/catalogs/ide-panels';
import { workbenchStore } from '~/lib/stores/workbench';

vi.mock('~/lib/stores/workbench', () => ({
  workbenchStore: {
    previewStoppedByUser: atom(false),
    previews: atom([]),
    workspaceLoading: atom(false),
    workspaceStatus: atom(undefined),
    workspaceLogs: atom([]),
    appendWorkspaceLog: vi.fn(),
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
vi.mock('~/lib/persistence/projectIdeMemory', () => ({
  getProjectIdeMemory: vi.fn().mockResolvedValue({ ui: {} }),
  saveProjectIdeMemory: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('react-toastify', () => ({ toast: { info: vi.fn(), error: vi.fn() } }));

const translations = vi.hoisted(() => ({ language: 'en', catalog: {} as Record<string, string> }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({
    i18n: { language: translations.language },
    t: (key: string, values?: { status?: string }) => values?.status ?? translations.catalog[key] ?? key,
  }),
}));
beforeEach(() => {
  translations.language = 'en';
  translations.catalog = {};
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

it.each(['resolve', 'reject'])(
  'starts B immediately and ignores a late %s from A, even after returning to A',
  async (outcome) => {
    let finish!: () => void;

    const start = vi.mocked(workbenchStore.startPreviewServer);
    start
      .mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            finish = () => (outcome === 'resolve' ? resolve('late A') : reject(new Error('late A')));
          }),
      )
      .mockImplementationOnce(() => new Promise(() => undefined));

    workbenchStore.workspaceStatus.set({ id: 'A', status: 'starting' } as never);

    const preview = (id: string) => <Preview projectId={id} setSelectedElement={() => undefined} />;
    const view = render(preview('A'));
    expect(start).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(290000);
    });
    view.rerender(preview('B'));
    expect(start).toHaveBeenCalledTimes(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(11000);
    });
    expect(view.container.textContent).not.toContain('idePanels.preview.startPending');

    if (outcome === 'resolve') {
      view.rerender(preview('A'));
      expect(start).toHaveBeenCalledTimes(3);
    }

    await act(async () => {
      finish();
    });

    if (outcome === 'resolve') {
      expect(view.container.textContent).toContain('idePanels.preview.startingCommand');
    }

    expect(view.container.textContent).not.toContain('late A');
    expect(view.queryByTestId('preview-not-running-state')).toBeNull();
    expect(toast.info).not.toHaveBeenCalled();

    if (outcome === 'reject') {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(290000);
      });
      expect(start).toHaveBeenCalledTimes(2);
      expect(view.container.textContent).toContain('idePanels.preview.startPending');
    }
  },
);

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

for (const [language, catalog] of [
  ['fr', idePanelsFr],
  ['en', idePanelsEn],
] as const) {
  for (const autoStart of [true, false]) {
    const screen = autoStart ? 'preview-loading-overlay' : 'preview-splash-sequence';

    it.each(['settled', 'pending'] as const)(
      `BUG-IDE-006 ${language} ${screen} grants a fresh deadline to a second %s attempt`,
      async (state) => {
        translations.language = language;
        translations.catalog = catalog;

        const restart = vi.mocked(workbenchStore.restartPreviewServer).mockReset().mockResolvedValueOnce('npm run dev');

        let settle!: (label: string) => void;
        restart.mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              settle = resolve;
            }),
        );
        workbenchStore.previewServerState.set({ status: 'error', error: 'Start denied' });

        const view = render(<Preview autoStart={autoStart} setSelectedElement={() => undefined} />);

        const advance = async (ms: number) =>
          act(async () => {
            await vi.advanceTimersByTimeAsync(ms);
          });
        await act(async () => {
          fireEvent.click(view.getByRole('button', { name: catalog['idePanels.preview.runPreview'] }));
          workbenchStore.previewServerState.set({ status: 'idle' });
        });
        await advance(2500);
        await advance(292500);
        expect(view.getByTestId(screen).textContent).toContain(catalog['idePanels.preview.stalledBody']);
        await act(async () => {
          fireEvent.click(view.getByRole('button', { name: catalog['idePanels.preview.stalledRestart'] }));

          if (state === 'settled') {
            settle('npm run dev');
          }
        });
        await advance(6000);
        expect(view.container.textContent).not.toContain(catalog['idePanels.preview.noPort']);
        expect(view.getByTestId(screen).textContent).not.toContain(catalog['idePanels.preview.startPending']);
        expect(view.getByTestId(screen).textContent).not.toContain(catalog['idePanels.preview.stalledBody']);
        expect(view.queryByRole('button', { name: catalog['idePanels.preview.stalledRestart'] })).toBeNull();
        await advance(293999);
        expect(view.queryByTestId('preview-not-running-state')).toBeNull();
        await advance(1);

        if (state === 'pending') {
          expect(view.getByTestId(screen).textContent).toContain(catalog['idePanels.preview.startPending']);
          expect(view.queryByTestId('preview-not-running-state')).toBeNull();
          await act(async () => {
            settle('npm run dev');
          });
          await advance(2500);
        }

        expect(view.getByTestId('preview-not-running-state').textContent).toContain(
          catalog['idePanels.preview.noPort'],
        );
        expect(restart).toHaveBeenCalledTimes(2);
        expect(workbenchStore.startPreviewServer).not.toHaveBeenCalled();
        expect(workbenchStore.reinstallDependencies).not.toHaveBeenCalled();
      },
    );

    it(`BUG-IDE-006 ${language} ${screen} offers retry after a stall and waits for a pending retry to settle`, async () => {
      translations.language = language;
      translations.catalog = catalog;

      const restart = vi.mocked(workbenchStore.restartPreviewServer).mockReset();

      let fail!: () => void;
      restart
        .mockResolvedValueOnce('npm run dev')
        .mockImplementationOnce(
          () =>
            new Promise((_, reject) => {
              fail = () => reject(new Error('Start denied'));
            }),
        )
        .mockResolvedValueOnce('npm run dev');
      workbenchStore.previewServerState.set({ status: 'error', error: 'Start denied' });

      const view = render(<Preview autoStart={autoStart} setSelectedElement={() => undefined} />);
      const run = () => view.getByRole('button', { name: catalog['idePanels.preview.runPreview'] });

      const advance = async (ms: number) =>
        act(async () => {
          await vi.advanceTimersByTimeAsync(ms);
        });
      await act(async () => {
        fireEvent.click(run());
        workbenchStore.previewServerState.set({ status: 'idle' });
      });
      await advance(2500);
      await advance(90000);
      expect(view.getByTestId(screen).textContent).not.toContain(catalog['idePanels.preview.stalledBody']);
      await advance(105000);
      expect(view.getByTestId(screen).textContent).toContain(catalog['idePanels.preview.stalledBody']);
      expect(view.getByTestId(screen).querySelector('.animate-spin')).toBeNull();
      fireEvent.click(view.getByRole('button', { name: catalog['idePanels.preview.stalledRestart'] }));
      await advance(310000);
      expect(view.getByTestId(screen).textContent).toContain(catalog['idePanels.preview.startPending']);
      expect(view.getByTestId(screen).querySelector('.animate-spin')).toBeNull();
      expect(view.queryByRole('button', { name: catalog['idePanels.preview.stalledRestart'] })).toBeNull();
      expect(restart).toHaveBeenCalledTimes(2);
      expect(workbenchStore.startPreviewServer).not.toHaveBeenCalled();
      expect(workbenchStore.reinstallDependencies).not.toHaveBeenCalled();
      fireEvent.click(view.getByRole('button', { name: catalog['idePanels.preview.viewLogs'] }));
      expect(view.container.querySelector('.bolt-preview-logs-panel')).toBeTruthy();
      fireEvent.click(view.container.querySelector('.bolt-preview-logs-close')!);
      await act(async () => {
        fail();
      });
      expect(view.getByTestId('preview-not-running-state').textContent).toContain(
        catalog['idePanels.preview.restartFailed'],
      );
      await act(async () => {
        fireEvent.click(run());
      });
      expect(restart).toHaveBeenCalledTimes(3);
      expect(restart).toHaveBeenLastCalledWith({ intent: 'user' });
      expect(view.queryByTestId('preview-not-running-state')).toBeNull();

      const port = { port: 4173, baseUrl: 'http://127.0.0.1:4173', ready: false, serving: false };
      act(() => workbenchStore.previews.set([port]));
      await advance(21000);
      expect(view.getByTestId('preview-not-running-state')).toBeTruthy();
      act(() => workbenchStore.previews.set([{ ...port, ready: true, serving: true }]));
      expect(view.getByTestId('preview-iframe').getAttribute('src')).toContain(port.baseUrl);
      fireEvent.load(view.getByTestId('preview-iframe'));
      expect(view.queryByTestId('preview-not-running-state')).toBeNull();
      expect(view.queryByTestId('preview-loading-overlay')).toBeNull();
      expect(view.queryByTestId('preview-splash-sequence')).toBeNull();
      expect(restart).toHaveBeenCalledTimes(3);
    });
  }
}

const livePort = (port: number) => ({ port, ready: true, serving: true, baseUrl: 'http://127.0.0.1:' + port });

it.each(['resolve', 'reject', 'reject-before-running'] as const)(
  'retires an old start on a confirmed replacement frame (%s)',
  async (outcome) => {
    let finish!: () => void;
    vi.mocked(workbenchStore.startPreviewServer).mockImplementationOnce(
      () =>
        new Promise((resolve, reject) => {
          finish = () => (outcome === 'resolve' ? resolve('obsolete command') : reject(new Error('obsolete failure')));
        }),
    );

    const view = render(<Preview setSelectedElement={() => undefined} />);
    act(() => workbenchStore.previews.set([livePort(4173)]));
    act(() => workbenchStore.previews.set([livePort(5180)]));

    const frame = view.getByTestId('preview-iframe');
    expect(frame.getAttribute('src')).toContain(':5180');
    fireEvent.load(frame);

    // A new snapshot of the same serving endpoint is not a new document.
    act(() => workbenchStore.previews.set([livePort(5180)]));

    const running = () => act(() => workbenchStore.previewServerState.set({ status: 'running' }));

    if (outcome !== 'reject-before-running') {
      running();
    }

    await act(async () => {
      finish();
    });

    if (outcome === 'reject-before-running') {
      expect(view.getByRole('alert')).toBeTruthy();
    }

    running();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(310000);
    });
    expect(view.getByTestId('preview-iframe').getAttribute('src')).toContain(':5180');
    expect(view.queryByRole('alert')).toBeNull();
    expect(view.queryByRole('button', { name: 'idePanels.preview.runPreview' })).toBeNull();
    fireEvent.click(view.getByTitle('idePanels.preview.webviewLogs'));
    expect(view.getByRole('region', { name: 'idePanels.preview.logsLabel' }).textContent).toContain(
      'idePanels.preview.rendered',
    );
    expect(workbenchStore.startPreviewServer).toHaveBeenCalledTimes(1);
    expect(workbenchStore.restartPreviewServer).not.toHaveBeenCalled();
    expect(workbenchStore.reinstallDependencies).not.toHaveBeenCalled();
  },
);

it('keeps a current failure on a previously loaded frame and permits a new retry while the old promise is outstanding', async () => {
  let rejectOld!: (reason: Error) => void;
  vi.mocked(workbenchStore.startPreviewServer).mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        rejectOld = reject;
      }),
  );

  const view = render(<Preview setSelectedElement={() => undefined} />);
  act(() => workbenchStore.previews.set([livePort(5180)]));
  act(() => workbenchStore.previewServerState.set({ status: 'running' }));
  fireEvent.load(view.getByTestId('preview-iframe'));
  act(() => workbenchStore.previewServerState.set({ status: 'error', error: 'current failure' }));

  const run = () => view.getByRole('button', { name: 'idePanels.preview.runPreview' });
  expect(view.getByRole('alert')).toBeTruthy();

  let rejectNew!: (reason: Error) => void;
  vi.mocked(workbenchStore.restartPreviewServer).mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        rejectNew = reject;
      }),
  );
  fireEvent.click(run());
  expect(workbenchStore.restartPreviewServer).toHaveBeenCalledTimes(1);
  act(() => workbenchStore.previewServerState.set({ status: 'starting' }));
  await act(async () => {
    rejectOld(new Error('previous failure'));
  });
  expect(view.queryByRole('alert')).toBeNull();
  await act(async () => {
    rejectNew(new Error('new failure'));
  });
  act(() => workbenchStore.previewServerState.set({ status: 'running' }));
  expect(view.getByRole('alert')).toBeTruthy();
  expect((run() as HTMLButtonElement).disabled).toBe(false);
  act(() => workbenchStore.previews.set([livePort(5180)]));
  expect(view.getByRole('alert')).toBeTruthy();
  act(() => workbenchStore.previewStoppedByUser.set(true));
  expect(view.queryByRole('alert')).toBeNull();
  expect(view.queryByTestId('preview-iframe')).toBeNull();
  expect(view.getByTestId('preview-not-running-state').textContent).toContain('idePanels.preview.userStopped');
});

it('requires a load from the current workspace and preserves a document error on live confirmation', async () => {
  let reject!: (reason: Error) => void;
  vi.mocked(workbenchStore.startPreviewServer).mockImplementationOnce(
    () =>
      new Promise((_, fail) => {
        reject = fail;
      }),
  );
  workbenchStore.workspaceStatus.set({ id: 'first', status: 'starting' } as never);

  const view = render(<Preview setSelectedElement={() => undefined} />);
  act(() => workbenchStore.previews.set([livePort(5180)]));

  const oldFrame = view.getByTestId('preview-iframe') as HTMLIFrameElement;
  fireEvent.load(oldFrame);
  act(() => workbenchStore.workspaceStatus.set({ id: 'second', status: 'running' } as never));

  const frame = view.getByTestId('preview-iframe') as HTMLIFrameElement;
  expect(frame).not.toBe(oldFrame);
  fireEvent.load(oldFrame);
  await act(async () => {
    reject(new Error('start rejected'));
  });
  act(() => workbenchStore.previewServerState.set({ status: 'running' }));
  expect(view.getByRole('button', { name: 'idePanels.preview.runPreview' })).toBeTruthy();
  fireEvent(
    window,
    new MessageEvent('message', {
      origin: new URL(frame.src).origin,
      source: frame.contentWindow,
      data: { type: 'PREVIEW_ERROR', message: 'current document error' },
    }),
  );
  fireEvent.load(frame);
  expect(view.getByRole('alert').textContent).toContain('idePanels.preview.reportedErrorTitle');
  expect(view.queryByRole('button', { name: 'idePanels.preview.runPreview' })).toBeNull();
  fireEvent.click(view.getByTitle('idePanels.preview.webviewLogs'));
  expect(view.getByRole('region', { name: 'idePanels.preview.logsLabel' }).textContent).toContain(
    'idePanels.preview.runtimeError',
  );
});
