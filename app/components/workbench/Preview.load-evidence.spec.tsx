/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { atom } from 'nanostores';
import { toast } from 'react-toastify';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Preview, PreviewNotRunningState } from './Preview';
import { idePanelsEn, idePanelsFr } from '~/lib/i18n/catalogs/ide-panels';
import { createI18nInstance } from '~/lib/i18n/runtime';
import { workspaceEvents } from '~/lib/runtime/workspace-events';
import { workbenchStore } from '~/lib/stores/workbench';
import { captureAndUploadThumbnail } from '~/lib/thumbnail-capture';
import { WORK_DIR } from '~/utils/constants';

vi.mock('~/lib/persistence/projectIdeMemory', () => ({
  getProjectIdeMemory: vi.fn().mockResolvedValue({ ui: {} }),
  saveProjectIdeMemory: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('~/lib/stores/workbench', () => ({
  workbenchStore: {
    appendWorkspaceLog: vi.fn(),
    setSelectedFile: vi.fn(),
    setCurrentDocumentScrollPosition: vi.fn(),
    currentView: atom('preview'),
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

const translations = vi.hoisted(() => ({ language: 'en', catalog: {} as Record<string, string> }));
vi.mock('~/lib/thumbnail-capture', () => ({ captureAndUploadThumbnail: vi.fn() }));
vi.mock('react-toastify', () => ({ toast: { info: vi.fn(), error: vi.fn() } }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({
    i18n: { language: translations.language },
    t: (key: string, values?: Record<string, unknown>) =>
      translations.catalog[key] ?? `${key}${values ? JSON.stringify(values) : ''}`,
  }),
}));
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  workbenchStore.previewStoppedByUser.set(false);
  workbenchStore.previews.set([]);
  workbenchStore.files.set({});
  workbenchStore.currentView.set('preview');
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
  translations.language = 'en';
  translations.catalog = {};
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function mountPreview() {
  workbenchStore.previews.set([{ port: 5173, ready: true, serving: true, baseUrl: 'https://fixture.invalid' }]);

  const view = render(<Preview setSelectedElement={() => undefined} autoStart={false} />);
  await act(async () => {
    await Promise.resolve();
  });
  fireEvent.click(view.getByTitle('idePanels.preview.webviewLogs'));

  const frame = view.getByTestId('preview-iframe') as HTMLIFrameElement;

  return { view, frame, status: () => view.getByRole('region', { name: 'idePanels.preview.logsLabel' }).textContent };
}

function report(
  frame: HTMLIFrameElement,
  type = 'PREVIEW_ERROR',
  origin = new URL(frame.src).origin,
  source: MessageEventSource | null = frame.contentWindow,
) {
  fireEvent(
    window,
    new MessageEvent('message', { source, origin, data: { type, message: 'Unexpected token in App.tsx' } }),
  );
}
it('closes the visible log region through its labelled close button', async () => {
  const { view } = await mountPreview();
  const region = view.getByRole('region', { name: 'idePanels.preview.logsLabel' });
  const close = view.getByRole('button', { name: 'idePanels.preview.hideLogs' });
  expect(region.contains(close)).toBe(true);
  expect(close.classList.contains('bolt-preview-logs-close')).toBe(true);
  fireEvent.click(close);
  expect(view.queryByRole('region', { name: 'idePanels.preview.logsLabel' })).toBeNull();
});

it('labels document load without claiming a functional application', () => {
  expect(idePanelsEn['idePanels.preview.rendered']).toBe(
    'Load event received. Content unverified. If needed, use “Refresh preview”.',
  );
  expect(idePanelsFr['idePanels.preview.rendered']).toBe(
    'Signal de chargement reçu. Contenu non vérifié. Au besoin, utilisez « Actualiser l’aperçu ».',
  );
});
it.each(['PREVIEW_ERROR', 'PREVIEW_UNHANDLED_REJECTION'])(
  'replaces the loaded status with %s from the current frame',
  async (type) => {
    const { frame, status } = await mountPreview();
    fireEvent.load(frame);
    expect(status()).toContain('idePanels.preview.rendered');
    report(frame, type);
    expect(status()).not.toContain('idePanels.preview.rendered');
    expect(status()).toContain('Unexpected token in App.tsx');
  },
);
it('keeps an unscoped edit unverified after load and visible content, without warning on the initial frame', async () => {
  const { view, frame } = await mountPreview();
  fireEvent.load(frame);
  report(frame, 'PREVIEW_CONTENT_VISIBLE');
  expect(view.queryByTestId('preview-version-note')).toBeNull();

  act(() => {
    workspaceEvents.emit('file:applied', { filePath: 'src/App.tsx', source: 'agent' });
  });
  fireEvent.load(frame);
  report(frame, 'PREVIEW_CONTENT_VISIBLE');
  expect(view.getByTestId('preview-version-note').textContent).toBe('idePanels.preview.checkVersion');

  report(frame);
  expect(view.queryByTestId('preview-version-note')).toBeNull();
  expect(view.getByRole('alert').textContent).toContain('idePanels.preview.reportedErrorTitle');
});

it('does not overwrite an error received before iframe load', async () => {
  const { frame, status } = await mountPreview();
  report(frame);
  fireEvent.load(frame);
  expect(status()).toContain('Unexpected token in App.tsx');
  expect(status()).not.toContain('idePanels.preview.rendered');
});
it('ignores errors from an unrelated window or previous origin', async () => {
  const { frame, status } = await mountPreview();
  fireEvent.load(frame);
  report(frame, 'PREVIEW_ERROR', 'https://old-project.invalid');
  report(frame, 'PREVIEW_ERROR', new URL(frame.src).origin, window);
  expect(status()).toContain('idePanels.preview.rendered');
  expect(workbenchStore.appendWorkspaceLog).not.toHaveBeenCalled();
});
it('clears a previous document error on navigation and rejects its old origin', async () => {
  const { frame, status, view } = await mountPreview();
  report(frame);
  expect(status()).toContain('Unexpected token in App.tsx');
  await act(async () => {
    workbenchStore.previews.set([{ port: 5173, ready: true, serving: true, baseUrl: 'https://next-project.invalid' }]);
  });
  fireEvent.load(view.getByTestId('preview-iframe'));
  report(frame, 'PREVIEW_ERROR', 'https://fixture.invalid');
  expect(status()).toContain('idePanels.preview.rendered');
  expect(status()).not.toContain('Unexpected token in App.tsx');
});
it('ignores a late error after user Stop removes the frame', async () => {
  const { frame, status } = await mountPreview();
  const source = frame.contentWindow;
  await act(async () => {
    workbenchStore.previewStoppedByUser.set(true);
  });
  report(frame, 'PREVIEW_ERROR', 'https://fixture.invalid', source);
  expect(status()).not.toContain('Unexpected token in App.tsx');
  expect(workbenchStore.appendWorkspaceLog).not.toHaveBeenCalled();
});
it.each(['PREVIEW_ERROR', 'PREVIEW_UNHANDLED_REJECTION', 'PREVIEW_BLANK'])(
  'surfaces %s without requiring the user to open technical panels',
  async (type) => {
    const { frame, view } = await mountPreview();
    fireEvent.click(view.getByTitle('idePanels.preview.hideLogs'));
    fireEvent.load(frame);
    report(frame, type);

    const alert = view.getByRole('alert');
    expect(alert.textContent).toContain('idePanels.preview.reportedErrorTitle');
    expect(alert.textContent).not.toContain('Unexpected token');
    fireEvent.click(view.getByRole('button', { name: 'idePanels.preview.viewLogs' }));
    expect(view.getByRole('region', { name: 'idePanels.preview.logsLabel' })).toBeTruthy();
  },
);
it('surfaces a Vite compilation signal and keeps its raw details out of the alert', async () => {
  const { frame, view } = await mountPreview();
  fireEvent(
    window,
    new MessageEvent('message', {
      source: frame.contentWindow,
      origin: new URL(frame.src).origin,
      data: { type: 'PREVIEW_ERROR', source: 'vite', message: 'Preview compilation failed' },
    }),
  );
  expect(view.getByRole('alert').textContent).toContain('idePanels.preview.reportedErrorTitle');
  expect(view.getByRole('alert').textContent).not.toContain('Preview compilation failed');
});

it('opens a known affected file at the reported line without running a command', async () => {
  const path = `${WORK_DIR}/src/App.tsx`;
  workbenchStore.files.set({ [path]: { type: 'file', content: 'source', isBinary: false } });

  const { frame, view } = await mountPreview();
  fireEvent(
    window,
    new MessageEvent('message', {
      source: frame.contentWindow,
      origin: new URL(frame.src).origin,
      data: {
        type: 'PREVIEW_ERROR',
        message: 'Unexpected token',
        filename: 'https://fixture.invalid/src/App.tsx',
        lineno: 334,
      },
    }),
  );
  fireEvent.click(view.getByRole('button', { name: 'idePanels.preview.openAffectedFile' }));
  expect(workbenchStore.setSelectedFile).toHaveBeenCalledWith(path);
  expect(workbenchStore.setCurrentDocumentScrollPosition).toHaveBeenCalledWith({ line: 333, column: 0 });
  expect(workbenchStore.currentView.get()).toBe('code');
  expect(workbenchStore.startPreviewServer).not.toHaveBeenCalled();
});
it('clears the visible alert on project navigation and user Stop', async () => {
  const { frame, view } = await mountPreview();
  report(frame);
  expect(view.getByRole('alert')).toBeTruthy();
  await act(async () => {
    workbenchStore.previews.set([{ port: 5173, ready: true, serving: true, baseUrl: 'https://next.invalid' }]);
  });
  expect(view.queryByRole('alert')).toBeNull();
  report(view.getByTestId('preview-iframe') as HTMLIFrameElement);
  expect(view.getByRole('alert')).toBeTruthy();
  await act(async () => {
    workbenchStore.previewStoppedByUser.set(true);
  });
  expect(view.queryByRole('alert')).toBeNull();
});

it('uses neutral log text for a reported error and resets it on navigation and Stop', async () => {
  const { frame, view } = await mountPreview();
  const logText = () => view.getByRole('region', { name: 'idePanels.preview.logsLabel' }).querySelector('pre')!;
  expect(logText().style.color).toBe('');
  report(frame);
  expect(logText().style.color).toBe('var(--bolt-elements-textPrimary)');
  await act(async () => {
    workbenchStore.previews.set([{ port: 5173, ready: true, serving: true, baseUrl: 'https://next.invalid' }]);
  });
  expect(logText().style.color).toBe('');
  report(view.getByTestId('preview-iframe') as HTMLIFrameElement);
  expect(logText().style.color).toBe('var(--bolt-elements-textPrimary)');
  await act(async () => {
    workbenchStore.previewStoppedByUser.set(true);
  });
  expect(logText().style.color).toBe('');
});

it('dates only an observed DOM before an error and offers a reload without exposing the exception', async () => {
  const { frame, view } = await mountPreview();
  fireEvent.load(frame);
  report(frame, 'PREVIEW_CONTENT_VISIBLE');
  report(frame);

  const warning = view.getByRole('alert');
  expect(warning.textContent).toContain('idePanels.preview.previousContent');
  expect(warning.textContent).not.toContain('Unexpected token');
  expect(warning.querySelector('time')?.dateTime).toBe(new Date().toISOString());
  expect(warning.querySelector('button')?.textContent).toContain('idePanels.preview.refresh');
});

it('does not date a load, unrelated origin, or content reported after the failure', async () => {
  const { frame, view } = await mountPreview();
  fireEvent.load(frame);
  report(frame, 'PREVIEW_CONTENT_VISIBLE', 'https://unrelated.invalid');
  report(frame);
  report(frame, 'PREVIEW_CONTENT_VISIBLE');
  expect(view.getByRole('alert').textContent).toContain('idePanels.preview.unconfirmedContent');
  expect(view.getByRole('alert').querySelector('time')).toBeNull();
});

it('warns when a new run fails while an earlier frame is still displayed', async () => {
  const { frame, view } = await mountPreview();
  fireEvent.load(frame);
  report(frame, 'PREVIEW_CONTENT_VISIBLE');
  act(() => {
    workbenchStore.previewServerState.set({ status: 'error', error: 'private run diagnostic' });
  });

  const warning = view.getByRole('alert');
  expect(warning.textContent).toContain('idePanels.preview.previousContent');
  expect(warning.textContent).not.toContain('private run diagnostic');
  expect(view.getByTestId('preview-iframe')).toBe(frame);
  expect(workbenchStore.restartPreviewServer).not.toHaveBeenCalled();
  fireEvent.click(view.getByRole('button', { name: 'idePanels.preview.runPreview' }));
  expect(workbenchStore.restartPreviewServer).toHaveBeenCalledWith({ intent: 'user' });
});

it('rejects queued diagnostics from an earlier opaque static document', () => {
  const update = (content: string) =>
    workbenchStore.files.set({ [`${WORK_DIR}/index.html`]: { type: 'file', content, isBinary: false } });
  update('<p>First</p>');

  const view = render(<Preview setSelectedElement={() => undefined} autoStart={false} />);
  const current = () => view.getByTestId('preview-iframe') as HTMLIFrameElement;
  const previous = current().contentWindow;
  act(() => {
    update('<p>Second</p>');
  });
  expect(current().srcdoc).toContain('Second');
  report(current(), 'PREVIEW_ERROR', 'null', previous);
  expect(workbenchStore.appendWorkspaceLog).not.toHaveBeenCalled();
  report(current(), 'PREVIEW_ERROR', window.location.origin);
  expect(workbenchStore.appendWorkspaceLog).not.toHaveBeenCalled();
  report(current(), 'PREVIEW_ERROR', 'null');
  expect(workbenchStore.appendWorkspaceLog).toHaveBeenCalledOnce();
});

it('isolates automatic HTML without relying on the browser popup preference', () => {
  workbenchStore.files.set({ [`${WORK_DIR}/index.html`]: { type: 'file', content: '<p>QA</p>', isBinary: false } });

  const view = render(<Preview setSelectedElement={() => undefined} autoStart={false} />);
  const frame = view.getByTestId('preview-iframe');
  const permissions = frame.getAttribute('sandbox')?.split(/\s+/);
  expect(permissions).toEqual(expect.arrayContaining(['allow-scripts', 'allow-forms']));

  for (const grant of [
    'allow-same-origin',
    'allow-popups',
    'allow-popups-to-escape-sandbox',
    'allow-top-navigation',
    'allow-top-navigation-by-user-activation',
  ]) {
    expect(permissions).not.toContain(grant);
  }
});

it('offers logs after a failed launch without running or reinstalling anything', () => {
  const viewLogs = vi.fn();
  const run = vi.fn();
  const reinstall = vi.fn();

  const view = render(
    <PreviewNotRunningState
      isRunning={false}
      detail="Launch failed"
      logs={['server stopped']}
      onViewLogs={viewLogs}
      onRun={run}
      onReinstall={reinstall}
    />,
  );

  const advanced = view.getByText('idePanels.preview.troubleshooting').closest('details')!;

  expect(view.getByText('Launch failed').closest('details')).toBeNull();
  expect(advanced.open).toBe(false);
  expect(advanced.textContent).toContain('server stopped');
  fireEvent.click(view.getByRole('button', { name: 'idePanels.preview.viewLogs' }));
  expect(viewLogs).toHaveBeenCalledOnce();
  expect(reinstall).not.toHaveBeenCalled();
  expect(run).not.toHaveBeenCalled();
  fireEvent.click(view.getByText('idePanels.preview.troubleshooting'));
  fireEvent.click(view.getByRole('button', { name: 'idePanels.preview.reinstallDependencies' }));
  expect(reinstall).toHaveBeenCalledOnce();
});

it('bounds proxy failures on a stale port, recovers on a live probe and respects Stop', async () => {
  const { createServer } = await import('node:http');
  const { mkdtempSync, writeFileSync, readFileSync, rmSync } = await import('node:fs');
  const dir = mkdtempSync('/tmp/preview-');
  const file = dir + '/index.html';
  const upstream = createServer((_, response) => response.end(readFileSync(file)));

  const listen = (server: typeof upstream) =>
    new Promise<string>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const address = server.address();

        if (address && typeof address !== 'string') {
          resolve('http://127.0.0.1:' + address.port);
        }
      });
    });

  let target = await listen(upstream);

  const proxy = createServer(async (_, response) => {
    try {
      response.end(await (await fetch(target)).text());
    } catch {
      response.writeHead(502).end('fetch failed');
    }
  });

  try {
    const baseUrl = await listen(proxy);
    writeFileSync(file, 'revision one');
    expect(await (await fetch(baseUrl)).text()).toBe('revision one');
    await new Promise<void>((resolve) => upstream.close(() => resolve()));

    const stale = { port: 5173, ready: true, serving: false, baseUrl };
    workbenchStore.previews.set([stale]);

    const view = render(<Preview setSelectedElement={() => undefined} autoStart={false} />);
    const frame = view.getByTestId('preview-iframe');

    for (let i = 0; i < 9; i++) {
      expect((await fetch(baseUrl)).status).toBe(502);
      fireEvent.load(frame);
    }
    expect(view.getByTestId('preview-not-running-state').textContent).toContain('5173');
    expect(workbenchStore.restartPreviewServer).not.toHaveBeenCalled();
    writeFileSync(file, 'revision two');
    target = await listen(upstream);
    expect(await (await fetch(baseUrl)).text()).toBe('revision two');
    act(() => workbenchStore.previews.set([{ ...stale, serving: true }]));
    fireEvent.load(view.getByTestId('preview-iframe'));
    expect(view.queryByTestId('preview-not-running-state')).toBeNull();
    act(() => workbenchStore.previewStoppedByUser.set(true));
    act(() => workbenchStore.previews.set([{ ...stale, serving: true }]));
    act(() => vi.advanceTimersByTime(30000));
    expect(view.queryByTestId('preview-iframe')).toBeNull();
    expect(workbenchStore.startPreviewServer).not.toHaveBeenCalled();
  } finally {
    proxy.close();
    upstream.close();
    rmSync(dir, { recursive: true });
  }
});

it('bounds a silent dead frame and attempts non-forced recovery only once per outage', async () => {
  const port = { port: 5173, ready: false, serving: false, baseUrl: 'https://fixture.invalid' };
  workbenchStore.workspaceStatus.set({ id: 'session', status: 'running' } as never);
  workbenchStore.previews.set([port]);

  const view = render(<Preview projectId="fixture" setSelectedElement={() => undefined} autoStart />);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(21000);
  });
  expect(view.getByTestId('preview-not-running-state').textContent).toContain('5173');
  expect(workbenchStore.startPreviewServer).toHaveBeenCalledTimes(1);
  act(() => workbenchStore.previews.set([{ ...port, serving: true }]));
  fireEvent.load(view.getByTestId('preview-iframe'));
  act(() => workbenchStore.previews.set([{ ...port }]));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(21000);
  });
  expect(workbenchStore.startPreviewServer).toHaveBeenCalledTimes(2);
  expect(workbenchStore.restartPreviewServer).not.toHaveBeenCalled();
  act(() => workbenchStore.previewStoppedByUser.set(true));
  act(() => workbenchStore.previews.set([{ ...port, serving: true }]));
  expect(view.queryByTestId('preview-iframe')).toBeNull();
  expect(workbenchStore.startPreviewServer).toHaveBeenCalledTimes(2);
});

it.each([
  ['fr', idePanelsFr, 'Aucune réponse confirmée sur le port 4173.'],
  ['en', idePanelsEn, 'No response confirmed on port 4173.'],
] as const)('renders the failed port in the %s diagnosis', (language, catalog, expected) => {
  const i18n = createI18nInstance(language);
  const key = 'idePanels.preview.upstreamUnavailable';

  i18n.addResourceBundle(language, 'translation', catalog, true, true);
  expect(i18n.t(key, { port: 4173 })).toContain(expected);
});

it('isolates console history when the mounted preview changes projects', async () => {
  workbenchStore.previews.set([{ port: 5173, ready: true, serving: true, baseUrl: 'https://fixture.invalid' }]);

  const preview = (projectId: string) => (
    <Preview projectId={projectId} setSelectedElement={() => undefined} autoStart={false} />
  );

  const view = render(preview('fixture-a'));
  fireEvent.click(view.getByTitle('idePanels.preview.openDevTools'));

  const frame = view.getByTestId('preview-iframe') as HTMLIFrameElement;
  report(frame);
  expect(view.getByRole('log').textContent).toContain('Unexpected token');

  const previousWindow = frame.contentWindow;
  const origin = new URL(frame.src).origin;
  view.rerender(preview('fixture-b'));

  const next = view.getByTestId('preview-iframe') as HTMLIFrameElement;
  expect(next).not.toBe(frame);
  report(next, 'PREVIEW_ERROR', origin, previousWindow);
  expect(view.getByRole('log').textContent).not.toContain('Unexpected token');
  expect(view.getByRole('log').textContent).toContain('idePanels.preview.noConsoleErrors');
  report(next);
  expect(view.getByRole('log').textContent).toContain('Unexpected token');
});

it.each([
  ['fr', 'failed'],
  ['fr', 'pending'],
  ['en', 'failed'],
  ['en', 'pending'],
] as const)('keeps automatic thumbnails quiet in %s but reports a manual failure (%s)', async (language, status) => {
  const catalog = language === 'fr' ? idePanelsFr : idePanelsEn;
  translations.language = language;
  translations.catalog = catalog;

  const refresh = vi.fn(async () => Response.json({ status, reason: 'internal-capture-detail' }));
  vi.stubGlobal('fetch', refresh);
  workbenchStore.previews.set([{ port: 5173, ready: true, serving: true, baseUrl: 'https://fixture.invalid' }]);

  const view = render(<Preview projectId="fixture" setSelectedElement={() => undefined} autoStart={false} />);
  const frame = view.getByTestId('preview-iframe') as HTMLIFrameElement;
  expect(refresh).not.toHaveBeenCalled();
  fireEvent.load(frame);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10_000);
  });
  expect(refresh).toHaveBeenCalledTimes(3);
  expect(refresh).toHaveBeenCalledWith('/api/projects/fixture/thumbnail/refresh', expect.anything());
  expect(toast.info).not.toHaveBeenCalled();
  expect(toast.error).not.toHaveBeenCalled();
  expect(view.container.textContent).not.toContain('internal-capture-detail');

  vi.mocked(captureAndUploadThumbnail).mockRejectedValueOnce(new Error('manual failure'));
  await act(async () => {
    fireEvent.click(view.getByTitle(catalog['idePanels.preview.captureThumbnail']));
  });
  expect(captureAndUploadThumbnail).toHaveBeenCalledWith('fixture', frame);
  expect(toast.error).toHaveBeenCalledExactlyOnceWith(catalog['idePanels.preview.thumbnailFailed']);
});

it.each(['provisional', 'opaque', 'focused', 'healthy', 'ready', 'visible', 'error', 'other-port'] as const)(
  'limits a recovery edge to the current provisional frame (%s)',
  (mode) => {
    const port = { port: 5173, ready: mode === 'ready', serving: true, baseUrl: 'https://fixture.invalid' };
    workbenchStore.previews.set([port]);

    const view = render(<Preview setSelectedElement={() => undefined} autoStart={false} />);
    const frame = view.getByTestId('preview-iframe') as HTMLIFrameElement;

    if (mode !== 'opaque') {
      Object.defineProperty(performance, 'getEntriesByName', {
        configurable: true,
        value: () => [
          { initiatorType: 'iframe', startTime: performance.now(), responseStatus: mode === 'healthy' ? 200 : 502 },
        ],
      });
    }

    fireEvent.load(frame);
    Reflect.deleteProperty(performance, 'getEntriesByName');

    if (mode === 'focused') {
      frame.focus();
      frame.blur();
    }

    const navigate = vi.spyOn(frame, 'src', 'set');

    if (mode === 'visible') {
      report(frame, 'PREVIEW_CONTENT_VISIBLE');
    } else if (mode === 'error') {
      report(frame);
    }

    const current = { ...port, port: mode === 'other-port' ? 4173 : port.port, ready: true };
    act(() => workbenchStore.previews.set([{ ...port, ready: false }]));
    act(() => workbenchStore.previews.set([current]));

    if (mode === 'other-port') {
      expect(view.getByTestId('preview-iframe')).not.toBe(frame);
    }

    fireEvent.load(view.getByTestId('preview-iframe'));
    act(() => workbenchStore.previews.set([{ ...current, ready: false }]));
    act(() => workbenchStore.previews.set([current]));
    act(() => vi.advanceTimersByTime(22500));
    expect(navigate).toHaveBeenCalledTimes(mode === 'provisional' ? 1 : 0);

    if (mode === 'error') {
      expect(view.getByRole('alert').textContent).toContain('idePanels.preview.reportedErrorTitle');
    }
  },
);

it.each(['gateway', 'healthy', 'opaque', 'focused', 'visible', 'later-navigation'] as const)(
  'consumes ready before load only for the pending observable 502 (%s)',
  (mode) => {
    const port = { port: 5173, ready: false, serving: true, baseUrl: 'https://fixture.invalid' };
    workbenchStore.previews.set([port]);

    const view = render(<Preview setSelectedElement={() => undefined} autoStart={false} />);
    const frame = view.getByTestId('preview-iframe') as HTMLIFrameElement;
    const navigate = vi.spyOn(frame, 'src', 'set');
    const startTime = performance.now();
    const ready = { ...port, ready: true };
    act(() => workbenchStore.previews.set([ready]));
    expect(navigate).not.toHaveBeenCalled();

    if (mode === 'focused') {
      frame.focus();
      frame.blur();
    } else if (mode === 'visible') {
      report(frame, 'PREVIEW_CONTENT_VISIBLE');
    }

    const responseStatus = mode === 'healthy' ? 200 : mode === 'opaque' ? 0 : 502;
    Object.defineProperty(performance, 'getEntriesByName', {
      configurable: true,
      value: () => [
        {
          initiatorType: 'iframe',
          startTime: mode === 'later-navigation' ? performance.now() + 1 : startTime,
          responseStatus,
        },
      ],
    });

    try {
      fireEvent.load(frame);
      expect(navigate).toHaveBeenCalledTimes(mode === 'gateway' ? 1 : 0);
      fireEvent.load(frame);
      act(() => workbenchStore.previews.set([port]));
      act(() => workbenchStore.previews.set([ready]));
      expect(navigate).toHaveBeenCalledTimes(mode === 'gateway' ? 1 : 0);
    } finally {
      Reflect.deleteProperty(performance, 'getEntriesByName');
    }
  },
);

it('keeps the static document loading until its load event (simulated iframe events)', () => {
  const view = render(<Preview setSelectedElement={() => undefined} autoStart={false} />);
  const content = '<!doctype html><main>Atelier fictif</main>';

  act(() => {
    workbenchStore.files.set({ [`${WORK_DIR}/index.html`]: { type: 'file', content, isBinary: false } });
    workbenchStore.previewServerState.set({ status: 'static' });
  });
  fireEvent.click(view.getByTitle('idePanels.preview.webviewLogs'));

  const frame = view.getByTestId('preview-iframe') as HTMLIFrameElement;
  const status = () => view.getByRole('region', { name: 'idePanels.preview.logsLabel' }).textContent;

  expect(frame.srcdoc).toBe(content);
  expect(status()).toContain('idePanels.preview.loadingWebview');
  fireEvent.load(frame);
  expect(status()).toContain('idePanels.preview.rendered');
  expect(workbenchStore.startPreviewServer).not.toHaveBeenCalled();
  report(frame, 'PREVIEW_ERROR', 'null');
  fireEvent.load(frame);
  expect(status()).toContain('Unexpected token in App.tsx');
});

it.each([
  'static-project',
  'static-html',
  'runtime-project',
  'runtime-url',
  'static-project-running',
  'runtime-project-running',
] as const)('keeps the replacement frame loading and rejects stale events (%s)', (mode) => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ status: 'pending' })),
  );

  const local = mode.startsWith('static');

  if (mode.endsWith('-running')) {
    workbenchStore.workspaceStatus.set({ id: 'fixture', status: 'running' } as never);
  }

  const setHtml = (id: string) => {
    const content = '<!doctype html><main>Fixture ' + id + '</main>';
    workbenchStore.files.set({ [WORK_DIR + '/index.html']: { type: 'file', content, isBinary: false } });
    workbenchStore.previewServerState.set({ status: 'static' });
  };
  const setUrl = (id: string) => {
    workbenchStore.previews.set([{ port: 5173, ready: true, serving: true, baseUrl: 'https://fixture.invalid/' + id }]);
  };

  if (local) {
    setHtml('a');
  } else {
    setUrl('a');
  }

  const component = (id: string) => <Preview projectId={id} setSelectedElement={() => undefined} autoStart={false} />;
  const view = render(component('fixture-a'));
  fireEvent.click(view.getByTitle('idePanels.preview.webviewLogs'));

  const status = () => view.getByRole('region', { name: 'idePanels.preview.logsLabel' }).textContent;
  const current = () => view.getByTestId('preview-iframe') as HTMLIFrameElement;
  const old = current();
  const source = old.contentWindow;
  expect(source).toBeTruthy();

  const origin = local ? 'null' : new URL(old.src).origin;
  expect(status()).toContain('idePanels.preview.loadingWebview');
  fireEvent.load(old);
  expect(status()).toContain('idePanels.preview.rendered');
  report(old, 'PREVIEW_ERROR', origin);
  expect(status()).toContain('Unexpected token');

  if (mode === 'static-html') {
    act(() => setHtml('b'));
  } else if (mode === 'runtime-url') {
    act(() => setUrl('b'));
  } else {
    view.rerender(component('fixture-b'));
  }

  const next = current();
  expect(next).not.toBe(old);
  expect(next.contentWindow).not.toBe(source);

  if (mode === 'runtime-url') {
    expect(next.src).not.toBe(old.src);
  }

  if (mode === 'static-html') {
    expect(next.srcdoc).toContain('Fixture b');
  }

  const loading = () => {
    expect(status()).toContain('idePanels.preview.loadingWebview');
    expect(status()).not.toMatch(/rendered|staticReady|preview\.ready|Unexpected token/);
    expect(view.queryByRole('alert')).toBeNull();
  };
  loading();
  fireEvent.load(old);
  fireEvent.error(old);
  report(next, 'PREVIEW_ERROR', origin, source);
  loading();
  fireEvent.load(next);
  report(next, 'PREVIEW_ERROR', origin, source);
  expect(status()).toContain('idePanels.preview.rendered');
  report(next, 'PREVIEW_ERROR', origin);
  fireEvent.load(next);
  expect(status()).toContain('Unexpected token');
  expect(view.getByRole('alert')).toBeTruthy();
  expect(workbenchStore.startPreviewServer).not.toHaveBeenCalled();
});
