/** @vitest-environment jsdom */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { FileChange, RuntimeAdapter } from '@vibecore/runtime-contract';
import JSZip from 'jszip';
import ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FilesStore } from './files';
import { WorkbenchStore } from './workbench';
import { publicationSaveTarget } from '~/components/deploy/publication-save-target';
import { prefetchInitialProjectArchive } from '~/lib/ide/initial-project-archive';
import { confirmsPanelWrite } from '~/lib/ide/panel-write-readback';
import { PublicationSaveError } from '~/lib/publication-save-error';
import { workspaceEvents } from '~/lib/runtime/workspace-events';

const { runtimeAdapterMock, runtimeFiles } = vi.hoisted(() => {
  const runtimeFiles = new Map<string, string>();

  const fileNodes = () =>
    [...runtimeFiles.entries()].map(([filePath, content]) => ({
      type: 'file' as const,
      name: filePath.split('/').pop() ?? filePath,
      path: filePath,
      content,
      encoding: 'utf8' as const,
    }));

  return {
    runtimeFiles,
    runtimeAdapterMock: {
      watchFiles: vi.fn(async () => () => undefined),
      watchPorts: vi.fn(async () => () => undefined),
      workdir: '/home/project',
      mode: 'test',
      listFiles: vi.fn(async () => fileNodes()),
      readFile: vi.fn(async (filePath: string) => ({
        content: runtimeFiles.get(filePath) ?? '',
        encoding: 'utf8' as const,
      })),
      writeFile: vi.fn(async (filePath: string, content: string) => {
        runtimeFiles.set(filePath, content);
      }),
      createFile: vi.fn(async (filePath: string, content: string) => {
        runtimeFiles.set(filePath, content);
      }),
      createDirectory: vi.fn(async () => undefined),
      listProcesses: vi.fn(async () => []),
      killProcess: vi.fn(async () => undefined),
      streamCommand: vi.fn(async function* () {
        yield { type: 'exit' as const, exitCode: 0 };
      }),
      runCommand: vi.fn(async () => ({ exitCode: 0, output: '' })),
      deleteFile: vi.fn(async (filePath: string) => {
        runtimeFiles.delete(filePath);
      }),
      startWorkspace: vi.fn(async () => ({
        id: 'ws-2',
        runtimeMode: 'remote-kubernetes' as const,
        status: 'running' as const,
        watchFiles: vi.fn(async () => () => undefined),
        watchPorts: vi.fn(async () => () => undefined),
        workdir: '/home/project',
        createdAt: '',
        updatedAt: '',
      })),
    },
  };
});

vi.mock('~/lib/runtime/RuntimeAdapterProvider', () => ({
  runtimeAdapter: runtimeAdapterMock,
  getRuntimeAdapter: () => runtimeAdapterMock,
}));

vi.mock('./previews', async () => {
  const { atom } = await import('nanostores');

  return {
    PreviewsStore: class {
      previews = atom([]);

      setObservationEnabled = vi.fn();
      setRuntime = vi.fn();
      refreshPorts = vi.fn(async () => undefined);
    },
  };
});

vi.mock('./terminal', async () => {
  const { atom } = await import('nanostores');

  return {
    TerminalStore: class {
      showTerminal = atom(true);
      boltTerminal = {
        ready: vi.fn(async () => undefined),
        terminal: {},
        process: {},
        executeCommand: vi.fn(async () => ({ exitCode: 0, output: '' })),
      };

      setRuntime = vi.fn();

      toggleTerminal = vi.fn();
    },
  };
});

let projectSequence = 0;

const path = '/home/project/audit.txt';

async function archiveBytes(content = 'saved document') {
  const zip = new JSZip();
  zip.file('audit.txt', content);

  return zip.generateAsync({ type: 'base64' });
}

async function archive(content = 'saved document') {
  return new Response(JSON.stringify({ archive: { base64: await archiveBytes(content) } }));
}

function delayNextArchiveDecode() {
  const decode = JSZip.loadAsync.bind(JSZip);

  let release!: () => void;

  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.spyOn(JSZip, 'loadAsync').mockImplementationOnce(async (...args) => {
    await gate;
    return decode(...args);
  });

  return release;
}

function setup() {
  const store = new WorkbenchStore();
  const projectId = `selection-restore-${++projectSequence}`;
  store.configureProject(projectId);

  return { store, projectId };
}

function stubArchive(load: () => Promise<Response>) {
  const downloads = vi.fn(load);
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) =>
      url.endsWith('/export/zip') ? downloads() : Promise.resolve(new Response(JSON.stringify({ proposals: [] }))),
    ),
  );

  return downloads;
}

function deploymentReadback(projectId: string) {
  return vi.fn(async () => ({
    status: 'ok',
    project: { id: projectId },
    panel: 'deployments',
    data: { selectedWorkspaceId: 'selected-workspace', deployments: [{ id: 'fixture-deployment' }] },
  }));
}

/*
 * Execute the real merged submission function, bound to the real shared
 * Workbench. Its BFF and workspace file transport are test boundaries; never
 * treat a fake BFF response as a build, publication, or anonymous URL proof.
 */
function bindCombinedSubmit(
  store: WorkbenchStore,
  projectId: string,
  panel: 'snapshots' | 'deployments',
  fetchPanel: (path: string, init: { body: FormData }) => Promise<Response>,
  loadPanel = deploymentReadback(projectId),
) {
  const source = readFileSync(resolve('app/components/chat/BaseChat.tsx'), 'utf8');
  const tree = ts.createSourceFile('BaseChat.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

  const container = tree.statements.find(
    (node): node is ts.FunctionDeclaration =>
      ts.isFunctionDeclaration(node) && node.name?.text === 'ProjectIdeApiServicePanel',
  );
  const submit = container?.body?.statements.find(
    (node): node is ts.FunctionDeclaration => ts.isFunctionDeclaration(node) && node.name?.text === 'submit',
  );

  if (!submit) {
    throw new Error('Missing actual merged submit function');
  }

  const compiled = ts.transpileModule(`return (${submit.getText(tree)});`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const bindings = {
    projectId,
    panel,
    publicationRequest: { current: 0 },
    selectPublication: vi.fn(), // Navigation only; the POST and file assertions use the actual submit function.
    requestedWorkspaceId: 'selected-workspace',
    FormData,
    fetchPanel,
    payload: undefined,
    setBusy: vi.fn(),
    setActionNotice: vi.fn(),
    setError: vi.fn(),
    loadPanel: panel === 'deployments' ? loadPanel : vi.fn(),
    confirmsPanelWrite,
    t: (key: string) => key,
    workbenchStore: store,
    publicationSaveTarget,
    PublicationSaveError,
    formatProjectPanelActionNotice: () => 'action-finished',
    panelActionFailureMessage: (result: { error: string }) => ({ message: result.error }),
    window: { dispatchEvent: vi.fn() },
    CustomEvent,
    console: { warn: vi.fn(), error: vi.fn() },
  };

  return new Function(...Object.keys(bindings), compiled)(...Object.values(bindings)) as (
    form: FormData,
  ) => Promise<boolean>;
}

async function combinedDraft() {
  const { store, projectId } = setup();
  store.configureRuntime(
    {
      ...runtimeAdapterMock,
      mode: 'remote-kubernetes',
      getWorkspaceStatus: vi.fn(async () => ({ id: 'selected-workspace', status: 'running' })),
    } as unknown as RuntimeAdapter,
    projectId,
  );
  runtimeFiles.set('audit.txt', 'BEFORE');
  stubArchive(() => archive('BEFORE'));
  await store.loadProjectStorageFiles();
  store.setSelectedFile(path);

  const restore = new FormData();
  restore.set('intent', 'restore');
  restore.set('snapshotId', 'fixture-checkpoint');

  const publish = new FormData();
  publish.set('provider', 'static');
  publish.set('workspaceId', 'selected-workspace');

  const acknowledgedRestore = async () => {
    runtimeFiles.set('audit.txt', 'RESTORED_A');
    return Response.json({
      ok: true,
      filesRestore: 'restored',
      editorArchive: await archiveBytes('RESTORED_A'),
      editorWorkspaceId: 'selected-workspace',
      editorRuntimeSynced: true,
    });
  };

  return { store, projectId, restore, publish, acknowledgedRestore };
}

describe('combined exact restore and publishing submit paths', () => {
  beforeEach(() => {
    localStorage.clear();
    runtimeFiles.clear();
    vi.clearAllMocks();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('applies archive A to the actual editor store, then flushes edit B before the actual publish submit calls its BFF', async () => {
    const f = await combinedDraft();
    const restorePost = vi.fn(async (_url: string, _init: { body: FormData }) => f.acknowledgedRestore());

    const publishPost = vi.fn(async (_url: string, _init: { body: FormData }) => {
      expect(runtimeFiles.get('audit.txt')).toBe('EDITED_B');
      return Response.json({ ok: true, deploymentId: 'fixture-deployment' }, { status: 202 });
    });

    const runRestore = bindCombinedSubmit(f.store, f.projectId, 'snapshots', restorePost);
    const runPublish = bindCombinedSubmit(f.store, f.projectId, 'deployments', publishPost);
    await expect(runRestore(f.restore)).resolves.toBe(true);
    expect(restorePost.mock.calls[0][0]).toBe(`/api/projects/${f.projectId}/ide-panel/snapshots`);
    expect(restorePost.mock.calls[0][1].body.get('editorWorkspaceId')).toBe('selected-workspace');
    expect(f.store.currentDocument.get()?.value).toBe('RESTORED_A');

    f.store.setCurrentDocumentContent('EDITED_B');
    expect(f.store.unsavedFiles.get()).toContain(path);

    let finish!: () => void;
    runtimeAdapterMock.writeFile.mockImplementationOnce(async (relativePath, content) => {
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      runtimeFiles.set(relativePath, content);
    });

    await Promise.all([
      expect(runPublish(f.publish)).resolves.toBe(true),
      (async () => {
        try {
          await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
          expect(publishPost).not.toHaveBeenCalled();
          expect(runtimeFiles.get('audit.txt')).toBe('RESTORED_A');
        } finally {
          finish?.();
        }
      })(),
    ]);
    expect(publishPost).toHaveBeenCalledExactlyOnceWith(`/api/projects/${f.projectId}/ide-panel/deployments`, {
      method: 'POST',
      body: f.publish,
    });
    expect(f.store.unsavedFiles.get().size).toBe(0);
  });

  it('refuses a clean publish while restore is pending, then publishes the restored bytes on retry', async () => {
    const f = await combinedDraft();

    let finish!: () => void;

    const restorePost = vi.fn(async () => {
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      return f.acknowledgedRestore();
    });

    const versionsAtPublicationPost: Array<string | undefined> = [];

    const publishPost = vi.fn(async () => {
      versionsAtPublicationPost.push(runtimeFiles.get('audit.txt'));
      return Response.json({ ok: true, deploymentId: 'fixture-deployment' }, { status: 202 });
    });

    const runRestore = bindCombinedSubmit(f.store, f.projectId, 'snapshots', restorePost);
    const runPublish = bindCombinedSubmit(f.store, f.projectId, 'deployments', publishPost);
    await Promise.all([
      expect(runRestore(f.restore)).resolves.toBe(true),
      (async () => {
        try {
          await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
          expect(f.store.currentDocument.get()?.value).toBe('BEFORE');
          expect(f.store.prepareSnapshotFileRefresh(f.projectId, 'selected-workspace')).toBeUndefined();
          await expect(runPublish(f.publish)).resolves.toBe(false);
          expect(publishPost).not.toHaveBeenCalled();
        } finally {
          finish?.();
        }
      })(),
    ]);
    expect(f.store.currentDocument.get()?.value).toBe('RESTORED_A');
    await expect(runPublish(f.publish)).resolves.toBe(true);
    expect(versionsAtPublicationPost).toEqual(['RESTORED_A']);
  });

  it('rejects a publication receipt when the panel reads back a different deployment', async () => {
    const f = await combinedDraft();
    const publishPost = vi.fn(async () => Response.json({ ok: true, deploymentId: 'another-id' }, { status: 202 }));
    const loadPanel = deploymentReadback(f.projectId);
    const runPublish = bindCombinedSubmit(f.store, f.projectId, 'deployments', publishPost, loadPanel);

    await expect(runPublish(f.publish)).resolves.toBe(false);
    expect(publishPost).toHaveBeenCalledOnce();
    expect(loadPanel).toHaveBeenCalledExactlyOnceWith({ silent: true, afterWrite: true });
  });

  it('refuses restore while a clean publish request is pending and releases the fence after a rejected POST', async () => {
    const f = await combinedDraft();

    let reject!: (error: Error) => void;

    const publishPost = vi.fn(
      async () =>
        new Promise<Response>((_resolve, fail) => {
          reject = fail;
        }),
    );

    const restorePost = vi.fn(f.acknowledgedRestore);
    const runRestore = bindCombinedSubmit(f.store, f.projectId, 'snapshots', restorePost);
    const runPublish = bindCombinedSubmit(f.store, f.projectId, 'deployments', publishPost);
    await Promise.all([
      expect(runPublish(f.publish)).resolves.toBe(false),
      (async () => {
        try {
          await vi.waitFor(() => expect(reject).toBeTypeOf('function'));
          await expect(runRestore(f.restore)).resolves.toBe(false);
          expect(restorePost).not.toHaveBeenCalled();
        } finally {
          reject?.(new Error('Fixture POST failed'));
        }
      })(),
    ]);
    await expect(runRestore(f.restore)).resolves.toBe(true);
    expect(f.store.currentDocument.get()?.value).toBe('RESTORED_A');
  });

  it('keeps a pending restore scoped to its target through remount but does not block another explicit workspace', async () => {
    const f = await combinedDraft();
    const restore = f.store.prepareSnapshotFileRefresh(f.projectId, 'selected-workspace')!;

    const changeRuntime = (id: string) =>
      f.store.configureRuntime(
        {
          ...runtimeAdapterMock,
          mode: 'remote-kubernetes',
          getWorkspaceStatus: vi.fn(async () => ({ id, status: 'running' })),
        } as unknown as RuntimeAdapter,
        f.projectId,
      );

    const publish = vi.fn(async () => 'POST_START');

    try {
      changeRuntime('other-workspace');
      await expect(f.store.withSavedFilesForPublication(f.projectId, publish, 'other-workspace')).resolves.toBe(
        'POST_START',
      );
      changeRuntime('selected-workspace');
      await expect(
        f.store.withSavedFilesForPublication(f.projectId, publish, 'selected-workspace'),
      ).rejects.toMatchObject({ code: 'PUBLICATION_SAVE_RESTORE_IN_PROGRESS' });
      expect(publish).toHaveBeenCalledOnce();
    } finally {
      restore.release();
    }

    await expect(f.store.withSavedFilesForPublication(f.projectId, publish, 'selected-workspace')).resolves.toBe(
      'POST_START',
    );
  });
});

describe('project storage hydration after returning to the IDE', () => {
  beforeEach(() => {
    localStorage.clear();
    runtimeFiles.clear();
    vi.clearAllMocks();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ proposals: [] }))),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('only offers the standalone document of the active project, revision and binding', async () => {
    const { store, projectId } = setup();
    const html = '<button>0</button>';
    const base64 = await new JSZip().file('index.html', html).generateAsync({ type: 'base64' });
    stubArchive(async () => new Response(JSON.stringify({ archive: { base64 }, manifestVersion: 7 })));
    await store.loadProjectStorageFiles();

    const current = () => store.standalonePreviewSource(projectId, 7);
    expect(current()).toBe(html);
    expect(store.standalonePreviewSource('other', 7)).toBeUndefined();
    expect(store.standalonePreviewSource(projectId, 8)).toBeUndefined();
    expect(store.standalonePreviewSource(projectId, undefined)).toBeUndefined();
    store.previewServerState.set({ status: 'error', error: 'build failed' });
    expect(current()).toBeUndefined();
    store.previewServerState.set({ status: 'idle' });
    store.previewStoppedByUser.set(true);
    expect(current()).toBeUndefined();
    store.previewStoppedByUser.set(false);
    expect(current()).toBe(html);
    store.configureProject('other');
    store.configureProject(projectId);
    expect(current()).toBeUndefined();
  });

  it.each(['missing revision', 'another file', 'nested path', 'script source'])(
    'declines passive HTML for %s',
    async (reason) => {
      const { store, projectId } = setup();

      const zip = new JSZip().file(
        reason === 'nested path' ? 'dist/index.html' : 'index.html',
        reason === 'script source' ? '<script src="main.js"></script>' : '<button>0</button>',
      );

      if (reason === 'another file') {
        zip.file('package.json', '{}');
      }

      const base64 = await zip.generateAsync({ type: 'base64' });
      stubArchive(
        async () =>
          new Response(
            JSON.stringify({ archive: { base64 }, manifestVersion: reason === 'missing revision' ? undefined : 7 }),
          ),
      );
      await store.loadProjectStorageFiles();
      expect(store.standalonePreviewSource(projectId, 7)).toBeUndefined();
    },
  );

  it.each(['confirmed', 'lost', 'conflict', 'revert', 'tab'] as const)(
    'explicit WebContainer save with %s response',
    async (outcome) => {
      const { store, projectId } = setup();

      const adapter = {
        ...runtimeAdapterMock,
        mode: 'webcontainer',
        writeFile: async (filePath: string, value: string, _options: unknown, receipt?: { persistence?: string }) => {
          runtimeFiles.set(filePath, value);

          if (receipt) {
            receipt.persistence = 'runtime-only';
          }
        },
      };
      store.configureRuntime(adapter as never, projectId);
      store.workspaceStatus.set({
        ...(await runtimeAdapterMock.startWorkspace()),
        runtimeMode: 'webcontainer',
        id: projectId,
        metadata: { projectId },
      });

      const requests: Record<string, any>[] = [];

      let dirtyDuringImport = false;
      vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
        if (url.endsWith('/export/zip')) {
          return Response.json({ archive: { base64: await archiveBytes('A') }, manifestVersion: 7 });
        }

        if (!url.endsWith('/files/import/zip')) {
          return Response.json({ proposals: [] });
        }

        const body = JSON.parse(String(init?.body));
        requests.push(body);
        dirtyDuringImport = store.unsavedFiles.get().has(path);

        if (outcome === 'conflict') {
          return Response.json({ code: 'IDE_STATE_VERSION_CONFLICT' }, { status: 409 });
        }

        if (outcome === 'lost') {
          throw new Error('fixture disconnected');
        }

        return Response.json({ editorSave: { projectId, sessionId: projectId, path: 'audit.txt', version: 8 } });
      });
      await store.loadProjectStorageFiles();
      store.setSelectedFile(path);
      store.setCurrentDocumentContent('B');
      await store.saveFile(path); // A completed workspace autosave never sends a durable write.
      expect(requests).toHaveLength(0);

      if (outcome === 'revert') {
        store.setCurrentDocumentContent('A');
        await store.saveCurrentDocument();
        expect(runtimeFiles.get('audit.txt')).toBe('A');
        expect(requests).toHaveLength(0);

        return;
      }

      const saved =
        outcome === 'tab' ? await store.saveExplicitTab(path) : await store.saveCurrentDocument('explicit-save');
      expect(runtimeFiles.get('audit.txt')).toBe('B');

      const unconfirmed = outcome === 'lost' || outcome === 'conflict';
      expect(dirtyDuringImport).toBe(true);
      expect(saved?.persistence).toBe(unconfirmed ? 'runtime-only' : 'manifest');
      expect(store.unsavedFiles.get().has(path)).toBe(unconfirmed);
      expect(requests).toHaveLength(1);
      expect(requests[0]).toMatchObject({
        sourceVersion: 7,
        editorSessionId: projectId,
        previousContents: { 'audit.txt': 'A' },
      });

      const zip = await JSZip.loadAsync(requests[0]!.zipBase64, { base64: true });
      expect(Object.keys(zip.files)).toEqual(['audit.txt']);
      expect(await zip.file('audit.txt')?.async('string')).toBe('B');

      if (unconfirmed) {
        const publish = vi.fn(async () => 'published');
        await expect(store.withSavedFilesForPublication(projectId, publish)).rejects.toMatchObject({
          code: 'PUBLICATION_FILES_NOT_SAVED',
        });
        expect(publish).not.toHaveBeenCalled();
        expect(store.unsavedFiles.get().has(path)).toBe(true);
        await store.saveCurrentDocument('explicit-save');
        expect(store.unsavedFiles.get().has(path)).toBe(true);
        expect(requests).toHaveLength(1);
        store.setCurrentDocumentContent('C');
        await store.saveFile(path);
        expect(store.unsavedFiles.get().has(path)).toBe(true);
      }
    },
  );

  describe('after a verified project checkpoint restore', () => {
    it('replaces stale bytes with an empty file while it stays selected, without an editor write', async () => {
      const { store, projectId } = setup();
      const downloads = stubArchive(() => archive('post-checkpoint marker'));
      await store.loadProjectStorageFiles();
      store.setSelectedFile(path);

      const restoration = store.prepareSnapshotFileRefresh(projectId)!;
      await expect(restoration.refresh(await archiveBytes(''))).resolves.toBe('refreshed');
      restoration.release();
      expect(downloads).toHaveBeenCalledTimes(1);
      expect(store.selectedFile.get()).toBe(path);
      expect(store.currentDocument.get()?.value).toBe('');
      expect(store.files.get()[path]).toMatchObject({ type: 'file', content: '' });
      expect(store.unsavedFiles.get().size).toBe(0);
      expect(runtimeAdapterMock.writeFile).not.toHaveBeenCalled();
    });

    it('rejects already-dirty restores and preserves a newly entered draft even if its path is absent from the archive', async () => {
      const { store, projectId } = setup();
      stubArchive(() => archive());
      await store.loadProjectStorageFiles();
      store.setSelectedFile(path);
      store.setCurrentDocumentContent('existing draft');
      expect(store.prepareSnapshotFileRefresh(projectId)).toBeUndefined();
      store.setCurrentDocumentContent('saved document');

      const restoration = store.prepareSnapshotFileRefresh(projectId)!;
      expect(store.prepareSnapshotFileRefresh(projectId)).toBeUndefined();

      const base64 = await new JSZip().generateAsync({ type: 'base64' });
      const releaseDecode = delayNextArchiveDecode();
      const refreshing = restoration.refresh(base64);
      store.setCurrentDocumentContent('newer draft');
      releaseDecode();

      await expect(refreshing).resolves.toBe('newer-edits');
      restoration.release();
      expect(store.currentDocument.get()?.value).toBe('newer draft');
      expect(store.unsavedFiles.get()).toContain(path);
      expect(runtimeAdapterMock.writeFile).not.toHaveBeenCalled();
    });

    it('blocks snapshot restore during a direct FilesStore save even without an editor draft', async () => {
      const { store, projectId } = setup();
      stubArchive(() => archive());
      await store.loadProjectStorageFiles();
      runtimeFiles.set('audit.txt', 'saved document');

      let started!: () => void;
      let release!: () => void;

      const writeStarted = new Promise<void>((resolve) => {
        started = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      runtimeAdapterMock.writeFile.mockImplementationOnce(async (path, content) => {
        started();
        await gate;
        runtimeFiles.set(path, content);
      });

      const saving = store.writeFileContent(path, 'new programmatic save');
      await writeStarted;

      try {
        expect(store.unsavedFiles.get().size).toBe(0);
        expect(store.prepareSnapshotFileRefresh(projectId)).toBeUndefined();
      } finally {
        release();
        await saving;
      }

      const restoration = store.prepareSnapshotFileRefresh(projectId);
      expect(restoration).toBeDefined();
      restoration?.release();
    });

    it('uses the acknowledged archive and ignores an older archive or runtime tree response', async () => {
      const { store, projectId } = setup();
      const downloads = stubArchive(() => archive());
      await store.loadProjectStorageFiles();
      store.setSelectedFile(path);

      let oldArchive!: (response: Response) => void;
      downloads.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            oldArchive = resolve;
          }),
      );

      const hydration = store.loadProjectStorageFiles();

      let oldListing!: (nodes: Awaited<ReturnType<RuntimeAdapter['listFiles']>>) => void;
      runtimeAdapterMock.listFiles.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            oldListing = resolve;
          }),
      );

      const listing = store.loadRuntimeFiles();
      const restoration = store.prepareSnapshotFileRefresh(projectId)!;
      await expect(restoration.refresh(await archiveBytes('restored archive'))).resolves.toBe('refreshed');
      restoration.release();
      oldArchive(await archive('old archive'));
      oldListing([{ name: 'audit.txt', path: 'audit.txt', type: 'file', content: 'old tree', encoding: 'utf8' }]);
      await expect(hydration).resolves.toBe(false);
      await listing;

      expect(store.currentDocument.get()?.value).toBe('restored archive');
      expect(store.files.get()[path]).toMatchObject({ content: 'restored archive' });
    });

    it('does not replace a completed newer save or a newly bound project', async () => {
      const { store, projectId } = setup();
      stubArchive(() => archive());
      await store.loadProjectStorageFiles();
      store.setSelectedFile(path);
      runtimeFiles.set('audit.txt', 'saved document');

      const restoration = store.prepareSnapshotFileRefresh(projectId)!;
      store.setCurrentDocumentContent('saved after restore started');
      await store.saveCurrentDocument();
      await expect(restoration.refresh(await archiveBytes('old snapshot'))).resolves.toBe('newer-edits');
      restoration.release();
      expect(store.currentDocument.get()?.value).toBe('saved after restore started');

      const next = store.prepareSnapshotFileRefresh(projectId)!;
      const base64 = await archiveBytes('must not reappear');
      const releaseDecode = delayNextArchiveDecode();
      const refreshing = next.refresh(base64);
      store.configureProject(`${projectId}-different`);
      await store.loadProjectStorageFiles();
      releaseDecode();
      await expect(refreshing).resolves.toBe('superseded');
      next.release();
      expect(store.files.get()[path]).toMatchObject({ content: 'saved document' });
    });

    it('accepts an empty archive and restores paths deleted before the checkpoint was applied', async () => {
      const { store, projectId } = setup();
      stubArchive(() => archive());
      await store.loadProjectStorageFiles();
      runtimeFiles.set('audit.txt', 'saved document');
      await store.deleteFile(path);

      const first = store.prepareSnapshotFileRefresh(projectId)!;
      await expect(first.refresh(await archiveBytes())).resolves.toBe('refreshed');
      first.release();
      expect(store.files.get()[path]).toMatchObject({ content: 'saved document' });

      const second = store.prepareSnapshotFileRefresh(projectId)!;
      const base64 = await new JSZip().generateAsync({ type: 'base64' });
      await expect(second.refresh(base64)).resolves.toBe('refreshed');
      second.release();
      expect(store.files.get()).toEqual({});
      expect(store.currentDocument.get()).toBeUndefined();
    });

    it('does not install an archive whose returned workspace differs from the known active workspace', async () => {
      const { store, projectId } = setup();
      stubArchive(() => archive());
      await store.loadProjectStorageFiles();

      const restoration = store.prepareSnapshotFileRefresh(projectId, 'current-runtime')!;
      const base64 = await archiveBytes('wrong runtime snapshot');
      await expect(restoration.refresh(base64, 'other-runtime')).resolves.toBe('unavailable');
      restoration.release();
      expect(store.files.get()[path]).toMatchObject({ content: 'saved document' });
    });

    it('does not replace the editor until the matching remote workspace acknowledges synchronization', async () => {
      const { store, projectId } = setup();
      store.configureRuntime(
        { ...runtimeAdapterMock, mode: 'remote-kubernetes' } as unknown as RuntimeAdapter,
        projectId,
      );
      runtimeFiles.set('audit.txt', 'saved document');
      stubArchive(() => archive());
      await store.loadProjectStorageFiles();

      const notify = vi.spyOn(workspaceEvents, 'emit');
      const restoration = store.prepareSnapshotFileRefresh(projectId, 'current-runtime')!;
      const base64 = await archiveBytes('restored content');
      await expect(restoration.refresh(base64, 'current-runtime', false)).resolves.toBe('runtime-pending');
      expect(notify).not.toHaveBeenCalledWith('snapshot:restored', expect.anything());
      expect(store.files.get()[path]).toMatchObject({ content: 'saved document' });
      await expect(restoration.refresh(base64, 'current-runtime', true)).resolves.toBe('refreshed');
      expect(store.files.get()[path]).toMatchObject({ content: 'restored content' });
      expect(notify).toHaveBeenCalledWith('snapshot:restored', { projectId, workspaceId: 'current-runtime' });
      restoration.release();
    });

    it('never applies remote editor bytes without a known active workspace', async () => {
      const { store, projectId } = setup();
      store.configureRuntime(
        { ...runtimeAdapterMock, mode: 'remote-kubernetes' } as unknown as RuntimeAdapter,
        projectId,
      );
      runtimeFiles.set('audit.txt', 'saved document');
      stubArchive(() => archive());
      await store.loadProjectStorageFiles();

      const restoration = store.prepareSnapshotFileRefresh(projectId)!;
      await expect(restoration.refresh()).resolves.toBe('unavailable');
      await expect(restoration.refresh(await archiveBytes('untrusted scope'), 'foreign-runtime', true)).resolves.toBe(
        'unavailable',
      );
      expect(store.files.get()[path]).toMatchObject({ content: 'saved document' });
      restoration.release();
    });

    it('reports a failed archive without clearing the current view', async () => {
      const { store, projectId } = setup();
      stubArchive(() => archive());
      await store.loadProjectStorageFiles();

      const restoration = store.prepareSnapshotFileRefresh(projectId)!;
      await expect(restoration.refresh('not-a-valid-archive')).resolves.toBe('unavailable');
      restoration.release();
      expect(store.files.get()[path]).toMatchObject({ content: 'saved document' });
    });
  });

  it('reads independent entries concurrently with a bounded working set and preserves archive order', async () => {
    const { store } = setup();
    const started: number[] = [];
    const releases: Array<() => void> = [];

    let active = 0;
    let peak = 0;

    const entries = Array.from({ length: 9 }, (_, index) => {
      const gate = new Promise<void>((resolve) => {
        releases.push(resolve);
      });
      return {
        name: `file-${index}.txt`,
        dir: false,
        async: vi.fn(async () => {
          started.push(index);
          peak = Math.max(peak, ++active);
          await gate;
          active--;

          return new TextEncoder().encode(`document ${index}`);
        }),
      };
    });
    vi.spyOn(JSZip, 'loadAsync').mockResolvedValue({
      files: Object.fromEntries(entries.map((entry) => [entry.name, entry])),
    } as unknown as JSZip);
    stubArchive(async () => new Response(JSON.stringify({ archive: { base64: 'controlled archive' } })));

    const pending = store.loadProjectStorageFiles();

    try {
      await vi.waitFor(() => expect(started).toHaveLength(4));
      expect(store.files.get()).toEqual({});

      for (const index of [3, 2, 1, 0]) {
        releases[index]();
      }
      await vi.waitFor(() => expect(started).toHaveLength(8));

      for (const index of [7, 6, 5, 4]) {
        releases[index]();
      }
      await vi.waitFor(() => expect(started).toHaveLength(9));
      releases[8]();
      expect(await pending).toBe(true);
      expect(peak).toBe(4);

      const files = Object.entries(store.files.get()).filter(([, file]) => file?.type === 'file');
      expect(files.map(([name]) => name)).toEqual(entries.map((entry) => `/home/project/${entry.name}`));

      for (let index = 0; index < entries.length; index++) {
        expect(files[index][1]).toMatchObject({ content: `document ${index}`, isBinary: false });
      }
    } finally {
      releases.forEach((release) => release());
      await pending;
    }
  });

  it('keeps binary bytes and Unicode text from a real archive while skipping directories', async () => {
    const { store } = setup();
    const zip = new JSZip();
    const binary = new Uint8Array([0, 255, 137, 80, 0, 42]);
    zip.folder('empty');
    zip.file('image.bin', binary);
    zip.file('unicode.txt', 'été 日本語 🧪');
    stubArchive(
      async () => new Response(JSON.stringify({ archive: { base64: await zip.generateAsync({ type: 'base64' }) } })),
    );
    expect(await store.loadProjectStorageFiles()).toBe(true);
    expect(store.files.get()['/home/project/image.bin']).toMatchObject({
      content: Buffer.from(binary).toString('base64'),
      isBinary: true,
    });
    expect(store.files.get()['/home/project/unicode.txt']).toMatchObject({ content: 'été 日本語 🧪', isBinary: false });
  });

  it('leaves the existing documents intact when one archive entry cannot be decoded', async () => {
    const { store } = setup();
    stubArchive(() => archive('last complete archive'));
    await store.loadProjectStorageFiles();

    const before = store.files.get();

    let release!: () => void;

    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const read = vi.fn(async (index: number) => {
      if (index === 0) {
        throw new Error('corrupt entry');
      }

      await gate;

      return new TextEncoder().encode('partial result');
    });
    const entries = Array.from({ length: 9 }, (_, index) => ({
      name: `file-${index}.txt`,
      dir: false,
      async: () => read(index),
    }));
    vi.spyOn(JSZip, 'loadAsync').mockResolvedValue({
      files: Object.fromEntries(entries.map((entry) => [entry.name, entry])),
    } as unknown as JSZip);

    try {
      await expect(store.loadProjectStorageFiles()).rejects.toThrow('corrupt entry');
      expect(read).toHaveBeenCalledTimes(4);
    } finally {
      release();
    }
    await Promise.resolve();
    await Promise.resolve();
    expect(read).toHaveBeenCalledTimes(4);
    expect(store.files.get()).toBe(before);
    expect(store.currentDocument.get()?.value).toBe('last complete archive');
  });

  it('protects writes made after early transport starts and still fetches fresh data on a later reload', async () => {
    const { store, projectId } = setup();

    let release!: () => void;

    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const downloads = stubArchive(async () => {
      await gate;
      return archive('older remote content');
    });
    void prefetchInitialProjectArchive(projectId);
    expect(await store.createFile(path, 'newer local content')).toBe(true);

    const pending = store.loadProjectStorageFiles();
    release();
    expect(await pending).toBe(true);
    expect(downloads).toHaveBeenCalledOnce();
    expect(store.files.get()[path]).toMatchObject({ content: 'newer local content' });

    downloads.mockResolvedValueOnce(await archive('new remote update'));
    expect(await store.loadProjectStorageFiles()).toBe(true);
    expect(downloads).toHaveBeenCalledTimes(2);
    expect(store.files.get()[path]).toMatchObject({ content: 'new remote update' });
  });

  it('rehydrates after a runtime rebind before the former 30-second cooldown expires', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1000);

    const { store, projectId } = setup();
    const downloads = stubArchive(() => archive());
    expect(await store.loadProjectStorageFiles()).toBe(true);
    expect(store.currentDocument.get()?.value).toBe('saved document');

    store.configureProject(undefined);
    store.configureRuntime({ ...runtimeAdapterMock } as never);
    store.configureProject(projectId);
    store.setSelectedFile(undefined);
    store.setDocuments(store.files.get());
    expect(store.files.get()).toEqual({});
    expect(store.currentDocument.get()).toBeUndefined();
    expect(store.filesHydrated.get()).toBe(false);

    expect(await store.loadProjectStorageFiles()).toBe(true);
    expect(downloads).toHaveBeenCalledTimes(2);
    expect(store.files.get()[path]?.type).toBe('file');
    expect(store.currentDocument.get()?.value).toBe('saved document');
    expect(store.filesHydrated.get()).toBe(true);
  });

  it('still downloads one archive for concurrent callers', async () => {
    const { store } = setup();

    let release!: () => void;

    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const downloads = stubArchive(async () => {
      await gate;
      return archive();
    });

    const first = store.loadProjectStorageFiles();
    const second = store.loadProjectStorageFiles();
    expect(downloads).toHaveBeenCalledTimes(1);
    release();
    expect(await Promise.all([first, second])).toEqual([true, true]);
    expect(store.currentDocument.get()?.value).toBe('saved document');
  });

  it('hydrates both store instances sharing a project and binding during concurrent requests', async () => {
    const { store: first, projectId } = setup();
    const second = new WorkbenchStore();
    second.configureProject(projectId);

    let release!: () => void;

    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    stubArchive(async () => {
      await gate;
      return archive('shared project archive');
    });

    const requests = [first.loadProjectStorageFiles(), second.loadProjectStorageFiles()];
    release();
    expect(await Promise.all(requests)).toEqual([true, true]);

    for (const store of [first, second]) {
      expect(store.files.get()[path]).toMatchObject({ content: 'shared project archive' });
      expect(store.currentDocument.get()?.value).toBe('shared project archive');
      expect(store.filesHydrated.get()).toBe(true);
    }
  });

  it.each(['created during request', ''])(
    'preserves a file created through the public API during archive hydration: %j',
    async (content) => {
      const { store } = setup();

      let release!: () => void;

      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      stubArchive(async () => {
        await gate;
        return archive('existing archive file');
      });

      const pending = store.loadProjectStorageFiles();
      const createdPath = '/home/project/created.txt';
      expect(await store.createFile(createdPath, content)).toBe(true);

      // The current createFile contract writes a space for an empty text input.
      const writtenContent = content === '' ? ' ' : content;
      expect(runtimeFiles.get('created.txt')).toBe(writtenContent);
      expect(store.files.get()[createdPath]).toMatchObject({ content: writtenContent });
      release();
      expect(await pending).toBe(true);
      expect(store.files.get()[createdPath]).toMatchObject({ content: writtenContent });
      expect(store.files.get()[path]).toMatchObject({ content: 'existing archive file' });
      store.setSelectedFile(createdPath);
      expect(store.currentDocument.get()?.value).toBe(writtenContent);
    },
  );

  it.each([false, true])(
    'respects a public deletion during a delayed archive, with recreation=%s',
    async (recreate) => {
      const { store } = setup();
      stubArchive(() => archive('old archived content'));
      await store.loadProjectStorageFiles();

      // Establish a runtime file through the same public path used by the IDE.
      expect(await store.createFile(path, 'old archived content')).toBe(true);

      let release!: () => void;

      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      stubArchive(async () => {
        await gate;
        return archive('old archived content');
      });

      const pending = store.loadProjectStorageFiles();
      expect(await store.deleteFile(path)).toBe(true);
      expect(runtimeFiles.has('audit.txt')).toBe(false);
      expect(store.files.get()[path]).toBeUndefined();

      if (recreate) {
        expect(await store.createFile(path, 'recreated content')).toBe(true);
        expect(runtimeFiles.get('audit.txt')).toBe('recreated content');
      }

      release();
      await pending;

      if (recreate) {
        expect(store.files.get()[path]).toMatchObject({ content: 'recreated content' });
        expect(store.currentDocument.get()?.value).toBe('recreated content');
      } else {
        expect(store.files.get()[path]).toBeUndefined();
        expect(store.currentDocument.get()).toBeUndefined();
      }
    },
  );

  it('retries an empty archive and an HTTP failure without caching either result', async () => {
    const { store } = setup();
    const downloads = stubArchive(() => archive());
    downloads.mockResolvedValueOnce(new Response(JSON.stringify({ archive: {} })));
    expect(await store.loadProjectStorageFiles()).toBe(false);
    downloads.mockResolvedValueOnce(new Response('', { status: 503 }));
    await expect(store.loadProjectStorageFiles()).rejects.toMatchObject({ status: 503 });
    expect(await store.loadProjectStorageFiles()).toBe(true);
    expect(downloads).toHaveBeenCalledTimes(3);
    expect(store.currentDocument.get()?.value).toBe('saved document');
  });

  it('does not hydrate project B with the late archive from project A', async () => {
    const { store } = setup();

    let release!: () => void;

    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    stubArchive(async () => {
      await gate;
      return archive('project A');
    });

    const pending = store.loadProjectStorageFiles();
    store.configureProject('different-project');
    release();
    expect(await pending).toBe(false);
    expect(store.files.get()).toEqual({});
    expect(store.filesHydrated.get()).toBe(false);
  });

  it('updates an inactive pane document without editing the globally selected file', async () => {
    const { store } = setup();
    const otherPath = '/home/project/other.txt';
    stubArchive(async () => {
      const zip = new JSZip();
      zip.file('audit.txt', 'saved audit');
      zip.file('other.txt', 'saved other');

      return new Response(JSON.stringify({ archive: { base64: await zip.generateAsync({ type: 'base64' }) } }));
    });
    await store.loadProjectStorageFiles();
    store.setSelectedFile(otherPath);
    store.setDocumentContent(path, 'audit draft');
    expect(store.currentDocument.get()?.value).toBe('saved other');
    expect(store.documents.get()[path]?.value).toBe('audit draft');
    expect([...store.unsavedFiles.get()]).toEqual([path]);
    store.setDocumentContent(path, 'saved audit');
    expect(store.unsavedFiles.get().size).toBe(0);
    expect(store.selectedFile.get()).toBe(otherPath);
  });

  it('preserves a dirty editor document when a subsequent archive is older', async () => {
    const { store } = setup();
    const downloads = stubArchive(() => archive('old persisted content'));
    await store.loadProjectStorageFiles();
    store.setSelectedFile(path);
    store.setCurrentDocumentContent('my unsaved draft');
    expect(store.unsavedFiles.get().has(path)).toBe(true);
    await store.loadProjectStorageFiles();
    expect(downloads).toHaveBeenCalledTimes(2);
    expect(store.currentDocument.get()?.value).toBe('my unsaved draft');
    expect(store.unsavedFiles.get().has(path)).toBe(true);
  });
  it.each(['new saved content', ''])(
    'preserves a concurrent successful save over a delayed archive: %j',
    async (content) => {
      const { store, projectId } = setup();
      stubArchive(() => archive('old persisted content'));
      await store.loadProjectStorageFiles();
      store.configureProject(undefined);
      store.configureRuntime({ ...runtimeAdapterMock } as never);
      store.configureProject(projectId);
      runtimeFiles.set(path, 'old persisted content');
      await store.loadRuntimeFiles();

      let release!: () => void;

      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      stubArchive(async () => {
        await gate;
        return archive('old persisted content');
      });

      store.setSelectedFile(path);
      store.setCurrentDocumentContent('saved before request');
      await store.saveCurrentDocument();

      const pending = store.loadProjectStorageFiles();
      store.setCurrentDocumentContent(content);
      await store.saveCurrentDocument();
      expect(store.unsavedFiles.get().has(path)).toBe(false);
      expect(store.files.get()[path]).toMatchObject({ content });
      release();
      await pending;
      expect(store.files.get()[path]).toMatchObject({ content });
      expect(store.currentDocument.get()?.value).toBe(content);
    },
  );

  it.each(['new before request', ''])(
    'adopts a later external archive after a successful local save: %j',
    async (content) => {
      const { store, projectId } = setup();
      stubArchive(() => archive('old persisted content'));
      await store.loadProjectStorageFiles();
      store.configureProject(undefined);
      store.configureRuntime({ ...runtimeAdapterMock } as never);
      store.configureProject(projectId);
      runtimeFiles.set(path, 'old persisted content');
      await store.loadRuntimeFiles();
      store.setSelectedFile(path);
      store.setCurrentDocumentContent(content);
      await store.saveCurrentDocument();
      expect(store.unsavedFiles.get().has(path)).toBe(false);
      expect(runtimeFiles.get('audit.txt')).toBe(content);
      stubArchive(() => archive('later external content'));
      await store.loadProjectStorageFiles();
      expect(store.currentDocument.get()?.value).toBe('later external content');
      expect(store.files.get()[path]).toMatchObject({ content: 'later external content' });
    },
  );

  it('hydrates a contentless listing rather than treating it as a saved empty file', async () => {
    const { store } = setup();
    runtimeAdapterMock.listFiles.mockResolvedValueOnce([
      { type: 'file', name: 'audit.txt', path, content: undefined, encoding: 'utf8' },
    ] as never);
    await store.loadRuntimeFiles();
    stubArchive(() => archive('archive content'));
    await store.loadProjectStorageFiles();
    expect(store.currentDocument.get()?.value).toBe('archive content');
  });

  it('uses a fresh flight after a runtime rebind and rejects the old archive', async () => {
    const { store } = setup();

    let release!: () => void;

    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const downloads = stubArchive(() => archive('new runtime archive'));
    downloads.mockImplementationOnce(async () => {
      await gate;
      return archive('old runtime archive');
    });

    const old = store.loadProjectStorageFiles();
    store.configureRuntime({ ...runtimeAdapterMock } as never);
    expect(await store.loadProjectStorageFiles()).toBe(true);
    expect(downloads).toHaveBeenCalledTimes(2);
    release();
    expect(await old).toBe(false);
    expect(store.currentDocument.get()?.value).toBe('new runtime archive');
  });

  it('does not resurrect a saved file deleted while an archive was delayed', async () => {
    const { store } = setup();
    stubArchive(() => archive());
    await store.loadProjectStorageFiles();
    store.setSelectedFile(path);
    store.setCurrentDocumentContent('saved then deleted');
    await store.saveCurrentDocument();

    let release!: () => void;

    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    stubArchive(async () => {
      await gate;
      return archive();
    });

    const pending = store.loadProjectStorageFiles();
    store.setDeletedPaths([path]);
    release();
    await pending;
    expect(store.files.get()[path]).toBeUndefined();
  });

  it('measures the pre-existing loss of a draft when the provider resets documents on rebind', async () => {
    const { store, projectId } = setup();
    stubArchive(() => archive('saved document'));
    await store.loadProjectStorageFiles();
    store.setSelectedFile(path);
    store.setCurrentDocumentContent('unsaved draft');
    store.configureProject(undefined);
    store.configureRuntime({ ...runtimeAdapterMock } as never);
    store.configureProject(projectId);
    store.setSelectedFile(undefined);
    store.setDocuments(store.files.get());
    expect(store.currentDocument.get()).toBeUndefined();

    // The prior document has already been discarded before archive hydration.
    expect(store.files.get()).toEqual({});
  });

  it.each(['archive-first', 'transcript-first'])(
    'does not replay old conversation content over the saved archive: %s',
    async (order) => {
      const { store, projectId } = setup();
      stubArchive(() => archive('NEW saved document'));
      await store.loadProjectStorageFiles();
      store.configureProject(undefined);
      store.configureRuntime({ ...runtimeAdapterMock } as never);
      store.configureProject(projectId);

      const replay = async () => {
        const artifact = {
          id: 'old-artifact',
          artifactId: 'old-artifact',
          messageId: 'old-message',
          title: 'Old transcript',
          type: 'bundled',
        };
        store.markHydratedMessages(['old-message']);
        store.addArtifact(artifact);

        const action = {
          artifactId: 'old-artifact',
          messageId: 'old-message',
          actionId: 'old-file',
          action: { type: 'file' as const, filePath: 'audit.txt', content: 'OLD conversation document' },
        };
        store.addAction(action);
        store.runAction(action);
        store.updateArtifact(artifact, { closed: true });
        await new Promise<void>((resolve) => store.addToExecutionQueue(async () => resolve()));
      };

      if (order === 'archive-first') {
        await store.loadProjectStorageFiles();
        await replay();
      } else {
        await replay();
        await store.loadProjectStorageFiles();
      }

      store.setSelectedFile(path);
      expect(store.files.get()[path]).toMatchObject({ content: 'NEW saved document' });
      expect(store.currentDocument.get()?.value).toBe('NEW saved document');
      expect(runtimeAdapterMock.writeFile).not.toHaveBeenCalled();
      expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes('/files/import/zip'))).toHaveLength(0);
    },
  );
  it('does not carry saved-path protection into another project', async () => {
    const { store } = setup();
    stubArchive(() => archive('project A'));
    await store.loadProjectStorageFiles();
    store.setSelectedFile(path);
    store.setCurrentDocumentContent('saved A');
    await store.saveCurrentDocument();
    store.configureProject('project-B-with-same-path');
    stubArchive(() => archive('project B'));
    await store.loadProjectStorageFiles();
    expect(store.files.get()[path]).toMatchObject({ content: 'project B' });
    expect(store.currentDocument.get()?.value).toBe('project B');
  });

  it('clears the previous project documents through cleanup even when the runtime is shared', async () => {
    const { store } = setup();
    stubArchive(() => archive('project B document'));
    await store.loadProjectStorageFiles();
    store.setSelectedFile(path);
    store.configureProject(undefined);
    store.configureRuntime(runtimeAdapterMock as unknown as RuntimeAdapter);
    store.configureProject('next-project-A');

    expect(store.files.get()).toEqual({});
    expect(store.documents.get()).toEqual({});
    expect(store.selectedFile.get()).toBeUndefined();
    expect(store.currentDocument.get()).toBeUndefined();
    expect(store.filesHydrated.get()).toBe(false);
    stubArchive(() => archive('project A document'));
    await store.loadProjectStorageFiles();
    expect(store.currentDocument.get()?.value).toBe('project A document');
  });

  it('keeps an unsaved document and selection through cleanup into the same project', async () => {
    const { store, projectId } = setup();
    stubArchive(() => archive('saved document'));
    await store.loadProjectStorageFiles();
    store.setSelectedFile(path);
    store.setCurrentDocumentContent('unsaved same-project draft');

    const documents = store.documents.get();
    store.configureProject(undefined);
    store.configureRuntime(runtimeAdapterMock as unknown as RuntimeAdapter);
    store.configureProject(projectId);
    store.configureProject(projectId);

    expect(store.documents.get()).toBe(documents);
    expect(store.selectedFile.get()).toBe(path);
    expect(store.unsavedFiles.get().has(path)).toBe(true);
    store.setDocuments(store.files.get());
    expect(store.currentDocument.get()?.value).toBe('unsaved same-project draft');
  });

  it('rejects the previous project archive after switching scope on the same runtime', async () => {
    const { store } = setup();

    let release!: (response: Response) => void;
    stubArchive(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    );

    const pending = store.loadProjectStorageFiles();
    store.configureProject(undefined);
    store.configureProject('new-project-after-pending-archive');
    release(await archive('stale previous project'));
    await expect(pending).resolves.toBe(false);
    expect(store.files.get()).toEqual({});
    expect(store.documents.get()).toEqual({});
  });

  it('rejects a runtime listing started before a same-adapter scope reset', async () => {
    let release!: (nodes: Awaited<ReturnType<RuntimeAdapter['listFiles']>>) => void;

    const runtime = {
      ...runtimeAdapterMock,
      listFiles: vi.fn(
        () =>
          new Promise<Awaited<ReturnType<RuntimeAdapter['listFiles']>>>((resolve) => {
            release = resolve;
          }),
      ),
    } as unknown as RuntimeAdapter;

    const files = new FilesStore(runtime);

    try {
      const pending = files.reloadFromRuntime();
      files.setRuntime(runtime);
      release([{ type: 'file', name: 'audit.txt', path, content: 'stale listing', encoding: 'utf8' }]);
      await pending;
      expect(files.files.get()).toEqual({});
      expect(files.filesCount).toBe(0);
    } finally {
      files.dispose();
    }
  });

  it('ignores callbacks and content reads from the previous watch binding', async () => {
    const callbacks: Array<(change: FileChange) => void> = [];

    let release!: (value: { content: string; encoding: 'utf8' }) => void;

    const runtime = {
      ...runtimeAdapterMock,
      watchFiles: vi.fn(async (_paths: string[], callback: (change: FileChange) => void) => {
        callbacks.push(callback);
        return () => undefined;
      }),
      readFile: vi.fn(
        () =>
          new Promise<{ content: string; encoding: 'utf8' }>((resolve) => {
            release = resolve;
          }),
      ),
    } as unknown as RuntimeAdapter;

    const files = new FilesStore(runtime);

    try {
      await vi.waitFor(() => expect(callbacks).toHaveLength(1));
      callbacks[0]({ type: 'create', path: 'old-read.txt' });
      files.setRuntime(runtime);
      await vi.waitFor(() => expect(callbacks).toHaveLength(2));
      callbacks[0]({ type: 'create', path: 'old-event.txt', content: 'old watcher' });
      release({ content: 'old deferred content', encoding: 'utf8' });

      // Drain the resolved read's microtasks without waiting an arbitrary duration.
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(files.files.get()).toEqual({});
      callbacks[1]({ type: 'create', path: 'new-event.txt', content: 'current watcher' });
      expect(files.files.get()['/home/project/new-event.txt']).toMatchObject({ content: 'current watcher' });
    } finally {
      files.dispose();
    }
  });

  it('stops a late previous watcher without stopping or poisoning the current watcher', async () => {
    const callbacks: Array<(change: FileChange) => void> = [];
    const stopPrevious = vi.fn();
    const stopCurrent = vi.fn();

    let releasePrevious!: (stop: () => void) => void;

    const runtime = {
      ...runtimeAdapterMock,
      watchFiles: vi.fn((_paths: string[], callback: (change: FileChange) => void) => {
        callbacks.push(callback);
        return callbacks.length === 1
          ? new Promise<() => void>((resolve) => {
              releasePrevious = resolve;
            })
          : Promise.resolve(stopCurrent);
      }),
    } as unknown as RuntimeAdapter;

    const files = new FilesStore(runtime);

    try {
      await vi.waitFor(() => expect(callbacks).toHaveLength(1));
      files.setRuntime(runtime);
      await vi.waitFor(() => expect(callbacks).toHaveLength(2));
      callbacks[1]({ type: 'create', path: 'current.txt', content: 'current project' });
      expect(files.files.get()['/home/project/current.txt']).toMatchObject({ content: 'current project' });

      releasePrevious(stopPrevious);
      await vi.waitFor(() => expect(stopPrevious).toHaveBeenCalledTimes(1));
      expect(stopCurrent).not.toHaveBeenCalled();
      callbacks[0]({ type: 'create', path: 'current.txt', content: 'obsolete project' });
      expect(files.files.get()['/home/project/current.txt']).toMatchObject({ content: 'current project' });
      callbacks[1]({ type: 'create', path: 'after-late-attach.txt', content: 'still receiving current events' });
      expect(files.files.get()['/home/project/after-late-attach.txt']).toMatchObject({
        content: 'still receiving current events',
      });
    } finally {
      files.dispose();
    }
    expect(stopCurrent).toHaveBeenCalledTimes(1);
    expect(stopPrevious).toHaveBeenCalledTimes(1);
  });

  it('rejects a remote content read from before a same-adapter scope reset', async () => {
    let release!: (value: { content: string; encoding: 'utf8' }) => void;

    const runtime = {
      ...runtimeAdapterMock,
      mode: 'remote-kubernetes',
      readFile: vi.fn(
        () =>
          new Promise<{ content: string; encoding: 'utf8' }>((resolve) => {
            release = resolve;
          }),
      ),
    } as unknown as RuntimeAdapter;

    const files = new FilesStore(runtime);

    try {
      files.replaceWithProjectStorageFiles([{ path: 'audit.txt', content: 'project B', isBinary: false }]);

      const pending = files.adoptRemoteContent(path);
      files.setRuntime(runtime);
      files.replaceWithProjectStorageFiles([{ path: 'audit.txt', content: 'project A', isBinary: false }]);
      release({ content: 'stale project B', encoding: 'utf8' });
      await expect(pending).resolves.toBe('hors-portee');
      expect(files.files.get()[path]).toMatchObject({ content: 'project A' });
    } finally {
      files.dispose();
    }
  });

  it('does not mark the new project hydrated when an old runtime listing completes', async () => {
    const { store } = setup();

    let release!: (nodes: Awaited<ReturnType<typeof runtimeAdapterMock.listFiles>>) => void;
    vi.spyOn(runtimeAdapterMock, 'listFiles').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );

    const pending = store.loadRuntimeFiles();
    store.configureProject(undefined);
    store.configureProject('new-project-with-pending-runtime-list');
    release([]);
    await pending;
    expect(store.files.get()).toEqual({});
    expect(store.documents.get()).toEqual({});
    expect(store.filesHydrated.get()).toBe(false);
  });

  it.each(['create-file', 'create-binary', 'create-folder', 'delete-file', 'delete-folder'] as const)(
    'does not apply an old %s completion to a different project with matching paths',
    async (operation) => {
      const { store } = setup();
      const child = '/home/project/folder/child.txt';
      const other = '/home/project/other.txt';
      const target = operation.includes('folder') ? '/home/project/folder' : path;

      const projectArchive = async (label: string) => {
        const zip = new JSZip();
        zip.file('audit.txt', `${label} audit`);
        zip.file('folder/child.txt', `${label} child`);
        zip.file('other.txt', `${label} other`);

        return new Response(JSON.stringify({ archive: { base64: await zip.generateAsync({ type: 'base64' }) } }));
      };
      stubArchive(() => projectArchive('A'));
      await store.loadProjectStorageFiles();
      store.setSelectedFile(operation === 'delete-folder' ? child : path);

      let release!: () => void;
      let backendCompleted = false;

      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const complete = async () => {
        await gate;
        backendCompleted = true;
      };

      if (operation === 'create-file') {
        vi.spyOn(runtimeAdapterMock, 'createFile').mockImplementationOnce(complete);
      }

      if (operation === 'create-binary') {
        vi.spyOn(runtimeAdapterMock, 'createFile').mockImplementationOnce(complete);
      }

      if (operation === 'create-folder') {
        vi.spyOn(runtimeAdapterMock, 'createDirectory').mockImplementationOnce(complete);
      }

      if (operation.startsWith('delete')) {
        vi.spyOn(runtimeAdapterMock, 'deleteFile').mockImplementationOnce(complete);
      }

      const pending =
        operation === 'create-file'
          ? store.createFile(path, '')
          : operation === 'create-binary'
            ? store.createFile(path, new Uint8Array([65]))
            : operation === 'create-folder'
              ? store.createFolder(target)
              : operation === 'delete-file'
                ? store.deleteFile(path)
                : store.deleteFolder(target);

      store.configureProject(undefined);
      store.configureProject(`completion-B-${operation}`);
      stubArchive(() => projectArchive('B'));
      await store.loadProjectStorageFiles();
      store.setSelectedFile(other);
      store.setDocumentContent(path, 'B unsaved audit');
      store.setDocumentContent(child, 'B unsaved child');

      const files = store.files.get();
      const documents = store.documents.get();
      const dirty = [...store.unsavedFiles.get()].sort();
      const deleted = store.getDeletedPaths();
      release();
      await expect(pending).resolves.toBe(true);
      expect(backendCompleted).toBe(true);
      expect.soft(store.files.get()).toEqual(files);
      expect.soft(store.documents.get()).toEqual(documents);
      expect.soft(store.selectedFile.get()).toBe(other);
      expect.soft([...store.unsavedFiles.get()].sort()).toEqual(dirty);
      expect.soft(store.getDeletedPaths()).toEqual(deleted);
    },
  );

  it.each(['file', 'folder'] as const)(
    'does not clear the new project tombstone after an old %s creation',
    async (kind) => {
      const { store } = setup();

      let release!: () => void;

      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const complete = async () => {
        await gate;
      };

      const target = kind === 'file' ? path : '/home/project/folder';

      if (kind === 'file') {
        vi.spyOn(runtimeAdapterMock, 'createFile').mockImplementationOnce(complete);
      } else {
        vi.spyOn(runtimeAdapterMock, 'createDirectory').mockImplementationOnce(complete);
      }

      const pending = kind === 'file' ? store.createFile(target, 'A creation') : store.createFolder(target);
      store.configureProject('new-project-with-tombstone');
      store.setDeletedPaths([target]);
      release();
      await expect(pending).resolves.toBe(true);
      expect(store.getDeletedPaths()).toContain(target);
      expect(store.files.get()[target]).toBeUndefined();
    },
  );
  it.each(['create', 'delete'] as const)(
    'ignores old %s UI completion after runtime changes within the same project',
    async (operation) => {
      const { store } = setup();
      stubArchive(() => archive('original'));
      await store.loadProjectStorageFiles();
      store.setSelectedFile(path);

      let release!: () => void;

      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      vi.spyOn(runtimeAdapterMock, operation === 'create' ? 'createFile' : 'deleteFile').mockImplementationOnce(
        () => gate,
      );

      const pending = operation === 'create' ? store.createFile(path, '') : store.deleteFile(path);
      store.configureRuntime({ ...runtimeAdapterMock } as unknown as RuntimeAdapter);
      stubArchive(() => archive('new runtime'));
      await store.loadProjectStorageFiles();
      store.setDocumentContent(path, 'new runtime draft');
      store.setSelectedFile(undefined);

      const files = store.files.get();
      const documents = store.documents.get();
      const dirty = [...store.unsavedFiles.get()];
      release();
      await expect(pending).resolves.toBe(true);
      expect(store.files.get()).toEqual(files);
      expect(store.documents.get()).toEqual(documents);
      expect(store.selectedFile.get()).toBeUndefined();
      expect([...store.unsavedFiles.get()]).toEqual(dirty);
      expect(store.getDeletedPaths()).toEqual([]);
    },
  );

  it.each(['create', 'delete'] as const)(
    'preserves a late backend %s failure without mutating the new project',
    async (operation) => {
      const { store } = setup();

      let reject!: (error: Error) => void;

      const gate = new Promise<void>((_, fail) => {
        reject = fail;
      });
      vi.spyOn(runtimeAdapterMock, operation === 'create' ? 'createFile' : 'deleteFile').mockImplementationOnce(
        () => gate,
      );

      const pending = operation === 'create' ? store.createFile(path, '') : store.deleteFile(path);
      store.configureProject('project-after-failed-write');
      stubArchive(() => archive('new project'));
      await store.loadProjectStorageFiles();
      store.setSelectedFile(path);
      store.setDocumentContent(path, 'new project draft');

      const files = store.files.get();
      const documents = store.documents.get();
      const failure = new Error('original backend write failed');
      const assertion = expect(pending).rejects.toBe(failure);
      reject(failure);
      await assertion;
      expect(store.files.get()).toEqual(files);
      expect(store.documents.get()).toEqual(documents);
      expect(store.selectedFile.get()).toBe(path);
      expect(store.unsavedFiles.get().has(path)).toBe(true);
      expect(store.getDeletedPaths()).toEqual([]);
    },
  );

  it('keeps same-project creation, selection and deletion behavior', async () => {
    const { store } = setup();
    const folder = '/home/project/new-folder';
    const file = `${folder}/created.txt`;
    await expect(store.createFolder(folder)).resolves.toBe(true);
    await expect(store.createFile(file, 'created content')).resolves.toBe(true);
    expect(store.files.get()[file]).toMatchObject({ content: 'created content' });
    expect(store.selectedFile.get()).toBe(file);
    await expect(store.deleteFile(file)).resolves.toBe(true);
    expect(store.files.get()[file]).toBeUndefined();
    expect(store.getDeletedPaths()).toContain(file);
    await expect(store.deleteFolder(folder)).resolves.toBe(true);
    expect(store.files.get()[folder]).toBeUndefined();
    expect(store.getDeletedPaths()).toContain(folder);
  });

  it('still refuses to overwrite a locked existing file before starting a backend write', async () => {
    const { store } = setup();
    stubArchive(() => archive('locked original'));
    await store.loadProjectStorageFiles();
    store.lockFile(path);

    try {
      const write = vi.spyOn(runtimeAdapterMock, 'createFile');
      write.mockClear();
      await expect(store.createFile(path, 'replacement')).resolves.toBe(false);
      expect(write).not.toHaveBeenCalled();
      expect(store.files.get()[path]).toMatchObject({ content: 'locked original', isLocked: true });
    } finally {
      store.unlockFile(path);
    }
  });
  it('does not persist a pending project A deletion under project B when the URL changes before configuration', async () => {
    const previousUrl = window.location.href;
    window.history.pushState({}, '', '/projects/write-url-A/ide');

    const { store } = setup();
    store.configureProject('write-url-A');

    let release!: () => void;

    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.spyOn(runtimeAdapterMock, 'deleteFile').mockImplementationOnce(() => gate);

    const keyB = 'bolt-deleted-paths:project:write-url-B';
    localStorage.setItem(keyB, JSON.stringify(['/home/project/B-existing-deletion.txt']));

    try {
      const pending = store.deleteFile(path);
      window.history.pushState({}, '', '/projects/write-url-B/ide');

      // React has not committed configureProject(B) or setRuntime yet.
      release();
      await expect(pending).resolves.toBe(true);
      expect(JSON.parse(localStorage.getItem(keyB)!)).toEqual(['/home/project/B-existing-deletion.txt']);
    } finally {
      window.history.replaceState({}, '', previousUrl);
    }
  });
  it.each(['create-file', 'create-folder', 'delete-file', 'delete-folder'] as const)(
    'keeps cache and selection unchanged for %s across URL scope before configuration',
    async (operation) => {
      const previousUrl = window.location.href;
      window.history.pushState({}, '', '/projects/url-owner-A/ide?tool=editor');

      const { store } = setup();
      store.configureProject('url-owner-A');
      stubArchive(() => archive('A document'));
      await store.loadProjectStorageFiles();
      store.setSelectedFile(path);
      store.setDocumentContent(path, 'A draft');

      const target = operation.includes('folder') ? '/home/project/folder' : path;
      const keyB = 'bolt-deleted-paths:project:url-owner-B';
      localStorage.setItem(keyB, JSON.stringify([target]));

      let release!: () => void;

      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const method =
        operation === 'create-file' ? 'createFile' : operation === 'create-folder' ? 'createDirectory' : 'deleteFile';
      vi.spyOn(runtimeAdapterMock, method).mockImplementationOnce(() => gate);

      try {
        const pending =
          operation === 'create-file'
            ? store.createFile(path, '')
            : operation === 'create-folder'
              ? store.createFolder(target)
              : operation === 'delete-file'
                ? store.deleteFile(path)
                : store.deleteFolder(target);
        store.setSelectedFile(undefined);

        const files = store.files.get();
        const documents = store.documents.get();
        window.history.pushState({}, '', '/projects/url-owner-B/ide?tool=editor');
        release();
        await expect(pending).resolves.toBe(true);
        expect.soft(store.files.get()).toEqual(files);
        expect.soft(store.documents.get()).toEqual(documents);
        expect.soft(store.selectedFile.get()).toBeUndefined();
        expect.soft(store.unsavedFiles.get().has(path)).toBe(true);
        expect.soft(JSON.parse(localStorage.getItem(keyB)!)).toEqual([target]);
        store.configureProject('url-owner-B');
        stubArchive(async () => {
          const zip = new JSZip();
          zip.file('other.txt', 'B document');

          return new Response(JSON.stringify({ archive: { base64: await zip.generateAsync({ type: 'base64' }) } }));
        });
        await store.loadProjectStorageFiles();
        store.setSelectedFile('/home/project/other.txt');
        expect(store.currentDocument.get()).toMatchObject({ value: 'B document' });
      } finally {
        window.history.replaceState({}, '', previousUrl);
      }
    },
  );

  it.each(['create', 'delete'] as const)(
    'allows pending %s when only the panel URL changes in the same project',
    async (operation) => {
      const previousUrl = window.location.href;
      window.history.pushState({}, '', '/projects/panel-owner/ide?tool=editor');

      const { store } = setup();
      store.configureProject('panel-owner');

      let release!: () => void;

      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      vi.spyOn(runtimeAdapterMock, operation === 'create' ? 'createFile' : 'deleteFile').mockImplementationOnce(
        () => gate,
      );

      try {
        const pending = operation === 'create' ? store.createFile(path, 'same project') : store.deleteFile(path);
        window.history.pushState({}, '', '/projects/panel-owner/ide?tool=preview');
        release();
        await expect(pending).resolves.toBe(true);

        if (operation === 'create') {
          expect(store.files.get()[path]).toMatchObject({ content: 'same project' });
          expect(store.selectedFile.get()).toBe(path);
        } else {
          expect(store.getDeletedPaths()).toContain(path);
          expect(JSON.parse(localStorage.getItem('bolt-deleted-paths:project:panel-owner')!)).toContain(path);
        }
      } finally {
        window.history.replaceState({}, '', previousUrl);
      }
    },
  );

  it('preserves an optimistically saved draft when a runtime listing starts during the pending write', async () => {
    const { store } = setup();
    runtimeFiles.set('audit.txt', 'old disk');
    stubArchive(() => archive('old disk'));
    await store.loadProjectStorageFiles();
    store.setSelectedFile(path);
    store.setCurrentDocumentContent('new draft');

    let release!: () => void;
    let started!: () => void;

    const writeStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.spyOn(runtimeAdapterMock, 'writeFile').mockImplementationOnce(async (filePath, content) => {
      started();
      await gate;
      runtimeFiles.set(filePath, content);
    });

    const pendingSave = store.saveFile(path);
    await writeStarted;
    expect(store.files.get()[path]).toMatchObject({ content: 'new draft' });

    // Listing starts after optimistic publication, while the actual write is still pending.
    await store.loadRuntimeFiles();
    expect.soft(store.files.get()[path]).toMatchObject({ content: 'new draft' });
    expect(store.currentDocument.get()).toMatchObject({ value: 'new draft' });
    expect(store.unsavedFiles.get().has(path)).toBe(true);
    release();
    await expect(pendingSave).resolves.toBe('new draft');
    expect(runtimeFiles.get('audit.txt')).toBe('new draft');
    expect(store.unsavedFiles.get().has(path)).toBe(false);
    expect.soft(store.files.get()[path]).toMatchObject({ content: 'new draft' });

    // A later ordinary document reconciliation must agree with the successful save.
    store.setDocuments(store.files.get());
    expect(store.currentDocument.get()).toMatchObject({ value: 'new draft' });
  });
  it.each(['file', 'folder'] as const)('preserves a later same-project selection while deleting a %s', async (kind) => {
    const { store } = setup();
    const first = '/home/project/first.txt';
    const target = '/home/project/deleted/current.txt';
    const later = '/home/project/new-selection.txt';

    const files = {
      [first]: { type: 'file' as const, content: 'first', isBinary: false },
      [target]: { type: 'file' as const, content: 'delete', isBinary: false },
      [later]: { type: 'file' as const, content: 'later', isBinary: false },
    };
    store.files.set(files);
    store.setDocuments(files);
    store.setSelectedFile(target);

    let release!: () => void;

    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.spyOn(runtimeAdapterMock, 'deleteFile').mockImplementationOnce(() => gate);

    const pending = kind === 'file' ? store.deleteFile(target) : store.deleteFolder('/home/project/deleted');
    store.setSelectedFile(later);
    release();
    await expect(pending).resolves.toBe(true);
    expect(store.files.get()[target]).toBeUndefined();
    expect(store.selectedFile.get()).toBe(later);
    expect(store.currentDocument.get()?.value).toBe('later');
  });

  it.each(['file', 'folder'] as const)(
    'still selects a surviving file when the deleted %s remains selected',
    async (kind) => {
      const { store } = setup();
      const first = '/home/project/first.txt';
      const target = '/home/project/deleted/current.txt';

      const files = {
        [first]: { type: 'file' as const, content: 'first', isBinary: false },
        [target]: { type: 'file' as const, content: 'delete', isBinary: false },
      };
      store.files.set(files);
      store.setDocuments(files);
      store.setSelectedFile(target);

      const pending = kind === 'file' ? store.deleteFile(target) : store.deleteFolder('/home/project/deleted');
      await expect(pending).resolves.toBe(true);
      expect(store.selectedFile.get()).toBe(first);
    },
  );
});
