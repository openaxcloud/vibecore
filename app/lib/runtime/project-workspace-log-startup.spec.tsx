// @vitest-environment jsdom
import { act, render, waitFor } from '@testing-library/react';
import type { RuntimeAdapter } from '@vibecore/runtime-contract';
import { atom } from 'nanostores';
import { StrictMode } from 'react';
import { expect, it, vi } from 'vitest';
import { ProjectWorkspaceProvider } from './ProjectWorkspaceProvider';
import { writeSeedMarker } from './workspace-seed-marker';
import { workbenchStore } from '~/lib/stores/workbench';

vi.mock('~/lib/webcontainer', () => ({ webcontainerRuntimeAdapter: {} }));
vi.mock('~/lib/stores/workbench', () => ({
  workbenchStore: {
    configureRuntime: vi.fn(),
    hasPendingPreviewStop: vi.fn(() => false),
    configureProject: vi.fn(),
    captureRuntimeScope: () => () => true,
    workspaceLoading: atom(false),
    stoppedWorkspace: atom(undefined),
    deferWorkspaceStart: vi.fn(() => vi.fn()),
    workspaceStatus: atom(null),
    workspaceError: atom(undefined),
    workspaceLogs: atom([]),
    quotaWarning: atom(undefined),
    billingUpgradePrompt: atom(undefined),
    currentView: atom('code'),
    previews: atom([]),
    setSelectedFile: vi.fn(),
    appendWorkspaceLog: vi.fn(),
    loadProjectStorageFiles: async () => true,
    refreshRuntimePorts: async () => {},
    loadRuntimeFiles: async () => {},
    startPreviewServer: async () => {},
    stopPreviewServer: async () => {},
  },
}));

it('finishes workspace startup while the log subscription is pending and releases a late subscription on unmount', async () => {
  const workspaceId = 'synthetic-workspace';
  writeSeedMarker(workspaceId, 'revision', Date.now());
  vi.stubGlobal('fetch', async () => Response.json({ revision: 'revision', data: { ports: [] } }));

  let connected!: (stop: () => void) => void;

  const watchLogs = vi.fn(
    () =>
      new Promise<() => void>((resolve) => {
        connected = resolve;
      }),
  );
  const adapter = {
    mode: 'remote-kubernetes',
    boot: async () => {},
    startWorkspace: async () => ({
      id: workspaceId,
      status: 'running',
      reused: true,
    }),
    watchLogs,
  } as unknown as RuntimeAdapter;
  const view = render(
    <ProjectWorkspaceProvider projectId="synthetic-project" workspaceId={workspaceId} adapter={adapter} />,
  );

  try {
    await waitFor(() => expect(watchLogs).toHaveBeenCalledOnce());
    expect(workbenchStore.workspaceStatus.get()?.status).toBe('running');
    expect(workbenchStore.workspaceLoading.get()).toBe(false);
  } finally {
    view.unmount();

    const stop = vi.fn();

    if (connected) {
      await act(async () => connected(stop));
      expect(stop).toHaveBeenCalledOnce();
    }

    vi.unstubAllGlobals();
    localStorage.clear();
  }
});

it('isolates a failed log subscription and keeps the next startup error visible', async () => {
  writeSeedMarker('healthy', 'revision', Date.now());
  vi.stubGlobal('fetch', async () => Response.json({ revision: 'revision', data: { ports: [] } }));

  const failure = new Error('synthetic logs unavailable');
  const reporter = vi.spyOn(console, 'error').mockImplementation(() => {});

  const adapter = {
    mode: 'remote-kubernetes',
    boot: async () => {},
    startWorkspace: async ({ id }: { id: string }) => {
      if (id === 'broken') {
        throw new Error('synthetic provision failure');
      }

      return { id, status: 'running', reused: true };
    },
    watchLogs: async () => {
      throw failure;
    },
  } as unknown as RuntimeAdapter;

  const project = (id: string) => <ProjectWorkspaceProvider projectId={id} workspaceId={id} adapter={adapter} />;
  const view = render(<StrictMode>{project('healthy')}</StrictMode>);

  try {
    await waitFor(() => expect(reporter).toHaveBeenCalledWith('Workspace log subscription failed:', failure));
    expect(workbenchStore.workspaceError.get()).toBeUndefined();
    expect(workbenchStore.workspaceStatus.get()?.id).toBe('healthy');
    expect(workbenchStore.workspaceLoading.get()).toBe(false);
    view.rerender(<StrictMode>{project('broken')}</StrictMode>);
    await waitFor(() => expect(workbenchStore.workspaceError.get()).toBe('The workspace could not be started.'));
    expect(workbenchStore.workspaceLoading.get()).toBe(false);
  } finally {
    view.unmount();
    reporter.mockRestore();
    vi.unstubAllGlobals();
    localStorage.clear();
  }
});

it('stops a late previous-project subscription and only delivers events for the new project', async () => {
  const projects = ['first', 'second'];

  for (const id of projects) {
    writeSeedMarker(id, 'revision', Date.now());
  }
  vi.stubGlobal('fetch', async () => Response.json({ revision: 'revision', data: { ports: [] } }));

  const listeners: Array<(event: { type: string; data: string }) => void> = [];
  const connections: Array<(stop: () => void) => void> = [];

  const adapter = {
    mode: 'remote-kubernetes',
    boot: async () => {},
    startWorkspace: async ({ id }: { id: string }) => ({ id, status: 'running', reused: true }),
    watchLogs: (listener: (typeof listeners)[number]) => {
      listeners.push(listener);
      return new Promise<() => void>((resolve) => connections.push(resolve));
    },
  } as unknown as RuntimeAdapter;
  const project = (id: string) => (
    <StrictMode>
      <ProjectWorkspaceProvider projectId={id} workspaceId={id} adapter={adapter} />
    </StrictMode>
  );

  const view = render(project('first'));
  const stops = [vi.fn(), vi.fn()];

  try {
    await waitFor(() => expect(connections).toHaveLength(1));
    view.rerender(project('second'));
    await waitFor(() => expect(connections).toHaveLength(2));
    await act(async () => connections.forEach((resolve, i) => resolve(stops[i])));
    expect(stops[0]).toHaveBeenCalledOnce();
    expect(stops[1]).not.toHaveBeenCalled();
    vi.mocked(workbenchStore.appendWorkspaceLog).mockClear();
    listeners.forEach((send, i) => send({ type: 'stdout', data: projects[i] }));
    expect(workbenchStore.appendWorkspaceLog).toHaveBeenCalledExactlyOnceWith({ type: 'stdout', data: 'second' });
    expect(workbenchStore.workspaceStatus.get()?.id).toBe('second');
  } finally {
    view.unmount();
    vi.unstubAllGlobals();
    localStorage.clear();
  }
  expect(stops[1]).toHaveBeenCalledOnce();
});

it('hydrates the editor on reload after Stop and defers runtime boot until explicit resume', async () => {
  const projectId = 'quiet-project';
  const id = 'quiet-workspace';
  writeSeedMarker(id, 'revision', Date.now());
  vi.stubGlobal('fetch', async () => Response.json({ revision: 'revision', data: { ports: [] } }));

  const boot = vi.fn();
  const startWorkspace = vi.fn(async () => ({ id, status: 'running', reused: true }));

  const adapter = {
    mode: 'remote-kubernetes',
    boot,
    startWorkspace,
    watchLogs: async () => vi.fn(),
  } as unknown as RuntimeAdapter;
  workbenchStore.stoppedWorkspace.set({ projectId, id });

  const hydrate = vi.spyOn(workbenchStore, 'loadProjectStorageFiles');
  const view = render(<ProjectWorkspaceProvider projectId={projectId} workspaceId={id} adapter={adapter} />);

  try {
    expect(hydrate).toHaveBeenCalledOnce();
    expect(boot).not.toHaveBeenCalled();
    expect(startWorkspace).not.toHaveBeenCalled();
    expect(workbenchStore.workspaceLoading.get()).toBe(false);

    const resume = vi.mocked(workbenchStore.deferWorkspaceStart).mock.calls.at(-1)![0];
    await act(async () => resume());
    expect(hydrate).toHaveBeenCalledOnce();
    expect(boot).toHaveBeenCalledOnce();
    expect(startWorkspace).toHaveBeenCalledOnce();
    expect(workbenchStore.workspaceStatus.get()?.id).toBe(id);
  } finally {
    view.unmount();
    hydrate.mockRestore();
    workbenchStore.stoppedWorkspace.set(undefined);
    vi.unstubAllGlobals();
    localStorage.clear();
  }
});

it('defers boot and reseed when the previous preview stop is unconfirmed', async () => {
  const boot = vi.fn();
  const startWorkspace = vi.fn();
  const adapter = { mode: 'remote-kubernetes', boot, startWorkspace } as unknown as RuntimeAdapter;
  const pending = vi.mocked(workbenchStore.hasPendingPreviewStop).mockReturnValue(true);
  const stop = vi.spyOn(workbenchStore, 'stopPreviewServer');
  const view = render(<ProjectWorkspaceProvider projectId="A" workspaceId="A1" adapter={adapter} />);

  try {
    expect(boot).not.toHaveBeenCalled();
    expect(startWorkspace).not.toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();
    expect(workbenchStore.workspaceLoading.get()).toBe(false);
  } finally {
    view.unmount();
    pending.mockReturnValue(false);
    stop.mockRestore();
  }
});
