/** @vitest-environment jsdom */

import type { FileNode, FileWriteReceipt } from '@vibecore/runtime-contract';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FilesStore } from './files';
import { WorkbenchStore } from './workbench';
import { publicationSaveTarget } from '~/components/deploy/publication-save-target';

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
      mode: 'webcontainer',
      listFiles: vi.fn(async (): Promise<FileNode[]> => fileNodes()),
      readFile: vi.fn(async (filePath: string) => ({
        content: runtimeFiles.get(filePath) ?? '',
        encoding: 'utf8' as const,
      })),
      writeFile: vi.fn(async (filePath: string, content: string, _options?: undefined, _receipt?: FileWriteReceipt) => {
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

const path = '/home/project/audit.txt';

describe('runtime listing against a newer successful save', () => {
  beforeEach(() => {
    localStorage.clear();
    runtimeFiles.clear();
    vi.clearAllMocks();
    runtimeAdapterMock.writeFile.mockImplementation(async (filePath, content) => {
      runtimeFiles.set(filePath, content);
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ proposals: [] }))),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('keeps a confirmed new agent file through remote listings without content', async () => {
    const store = new WorkbenchStore();

    store.setAgentPatchReviewRequired(true);

    const artifact = { id: 'proof', artifactId: 'proof', messageId: 'first', title: 'Proof', type: 'bundled' as const };

    const action = {
      artifactId: artifact.id,
      messageId: artifact.messageId,
      actionId: '0',
      action: { type: 'file' as const, filePath: 'proof.txt', content: 'local-5bac820c\n' },
    };

    const previous = runtimeAdapterMock.listFiles.getMockImplementation()!;

    runtimeAdapterMock.mode = 'remote-kubernetes';
    runtimeAdapterMock.listFiles.mockImplementation(async () =>
      (await previous()).map(({ type, name, path }) => ({ type, name, path })),
    );

    try {
      store.addArtifact(artifact, { batchReview: true });
      store.addAction(action);
      store.runAction(action);
      store.updateArtifact(artifact, { closed: true });
      await store.attendreLaFinDesTaches();
      expect(await store.applyAutomaticAgentPatchProposal('proof:0')).toBe('accepted');
      expect(runtimeFiles.get('proof.txt')).toBe(action.action.content);
      await store.loadRuntimeFiles();
      expect(store.files.get()['/home/project/proof.txt']).toMatchObject({ content: action.action.content });
      expect(store.documents.get()['/home/project/proof.txt']?.value).toBe(action.action.content);
    } finally {
      runtimeAdapterMock.mode = 'webcontainer';
      runtimeAdapterMock.listFiles.mockImplementation(previous);
      store.abortAllActions();
      store.flushWorkspaceLogs();
    }
  });

  it.each(['', 'newer bytes'])('prefers explicit runtime content %j over an earlier confirmation', async (content) => {
    const store = new WorkbenchStore();
    store.configureRuntime({ ...runtimeAdapterMock, mode: 'remote-kubernetes' } as never);
    runtimeFiles.set('audit.txt', content);
    await store.loadRuntimeFiles('.', { confirmedNewFile: { path, content: 'earlier' } });
    expect(store.files.get()[path]).toMatchObject({ content });
  });

  it('does not recreate a missing path from a confirmation', async () => {
    const store = new WorkbenchStore();
    store.configureRuntime({ ...runtimeAdapterMock, mode: 'remote-kubernetes' } as never);
    await store.loadRuntimeFiles('.', { confirmedNewFile: { path, content: 'earlier' } });
    expect(store.files.get()[path]).toBeUndefined();
  });

  it.each([false, true])('never stages refused agent bytes in an open editor (concurrent edit: %s)', async (edit) => {
    const store = new WorkbenchStore();
    runtimeFiles.set('audit.txt', 'B');
    await store.loadRuntimeFiles();
    store.setAgentPatchReviewRequired(true);

    const unsubscribe = store.files.listen((files) => store.setDocuments(files));

    try {
      const apply = async (id: string) => {
        const action = {
          artifactId: id,
          messageId: id,
          actionId: id,
          action: { type: 'file' as const, filePath: 'audit.txt', content: id },
        };

        const artifact = { id, artifactId: id, messageId: id, title: 'Example', type: 'bundled' as const };
        store.addArtifact(artifact, { batchReview: true });
        store.addAction(action);
        store.runAction(action);
        store.updateArtifact(artifact, { closed: true });
        await store.attendreLaFinDesTaches();

        return store.applyAutomaticAgentPatchProposal(id + ':' + id);
      };

      const read = () => store.documents.get()[path]?.value;
      expect(read()).toBe('B');

      let pending: string | undefined;
      runtimeAdapterMock.writeFile.mockImplementationOnce(async () => {
        pending = read();

        if (edit) {
          store.setDocumentContent(path, 'user');
        }

        throw new Error('write refused');
      });
      expect(await apply('C')).toBe('failed');
      store.abortAllActions();
      expect([pending, read(), store.unsavedFiles.get().has(path)]).toEqual(['B', edit ? 'user' : 'B', edit]);

      const status = await apply('D');

      if (edit) {
        expect(status).not.toBe('accepted');
        expect(store.unsavedFiles.get().has(path)).toBe(true);
        expect(store.agentPatchProposals.get()['D:D']?.conflit).toBe(true);
      } else {
        expect(status).toBe('accepted');
        expect(store.agentPatchProposals.get()['C:C']).toBeUndefined();
      }

      expect(runtimeFiles.get('audit.txt')?.trim()).toBe(edit ? 'B' : 'D');
      expect(read()?.trim()).toBe(edit ? 'user' : 'D');
      expect(runtimeAdapterMock.writeFile).toHaveBeenCalledTimes(edit ? 1 : 2);
    } finally {
      unsubscribe();
      store.flushWorkspaceLogs();
    }
  });

  async function publicationDraft() {
    const store = new WorkbenchStore();
    store.configureProject('project-a');
    runtimeFiles.set('audit.txt', 'ORIGINAL');
    await store.loadRuntimeFiles();
    store.setCurrentDocumentContent('DRAFT');

    return store;
  }

  it('returns no save notification without an open document', async () => {
    expect(await new WorkbenchStore().saveCurrentDocument()).toBeUndefined();
    expect(runtimeAdapterMock.writeFile).not.toHaveBeenCalled();
  });

  it('returns no success notification after a project switch during the write', async () => {
    const store = await publicationDraft();
    runtimeAdapterMock.writeFile.mockImplementationOnce(async () => {
      store.configureProject('project-b');
    });
    await expect(store.saveCurrentDocument()).rejects.toMatchObject({ code: 'FILE_SAVE_SCOPE_CHANGED' });
    expect(runtimeAdapterMock.writeFile).toHaveBeenCalledOnce();
  });

  it.each(['manifest', 'runtime-only'] as const)(
    'returns the receipt from the exact write: %s',
    async (persistence) => {
      const store = await publicationDraft();
      runtimeAdapterMock.writeFile.mockImplementationOnce(async (filePath, content, _options, receipt) => {
        runtimeFiles.set(filePath, content);

        if (receipt) {
          receipt.persistence = persistence;
        }
      });
      expect(await store.saveCurrentDocument()).toEqual({ filePath: path, persistence });
      expect(runtimeAdapterMock.writeFile).toHaveBeenCalledOnce();
    },
  );

  it('does not infer durable persistence from a completed legacy write', async () => {
    const store = await publicationDraft();
    expect(await store.saveCurrentDocument()).toEqual({ filePath: path, persistence: undefined });
  });

  it('publication waits for the save receipt before sending the request', async () => {
    const store = await publicationDraft();

    let finishWrite!: () => void;
    runtimeAdapterMock.writeFile.mockImplementationOnce(async (filePath, content) => {
      await new Promise<void>((resolve) => {
        finishWrite = resolve;
      });
      runtimeFiles.set(filePath, content);
    });

    const publish = vi.fn(async () => {
      expect(runtimeFiles.get('audit.txt')).toBe('DRAFT');
      expect(store.unsavedFiles.get().size).toBe(0);

      return 'REQUEST_SENT';
    });

    const publishing = store.withSavedFilesForPublication('project-a', publish);
    await vi.waitFor(() => expect(finishWrite).toBeDefined());
    expect(publish).not.toHaveBeenCalled();
    finishWrite();
    await expect(publishing).resolves.toBe('REQUEST_SENT');
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it('publication does not send after a rejected save and keeps the draft dirty', async () => {
    const store = await publicationDraft();
    runtimeAdapterMock.writeFile.mockRejectedValueOnce(new Error('READ_ONLY'));

    const publish = vi.fn(async () => undefined);
    await expect(store.withSavedFilesForPublication('project-a', publish)).rejects.toThrow('READ_ONLY');
    expect(publish).not.toHaveBeenCalled();
    expect(store.unsavedFiles.get().has(path)).toBe(true);
    expect(store.currentDocument.get()?.value).toBe('DRAFT');
  });

  it('publication refuses a newer edit made while a save is pending', async () => {
    const store = await publicationDraft();

    let finishWrite!: () => void;
    runtimeAdapterMock.writeFile.mockImplementationOnce(async (filePath, content) => {
      await new Promise<void>((resolve) => {
        finishWrite = resolve;
      });
      runtimeFiles.set(filePath, content);
    });

    const publish = vi.fn(async () => undefined);
    const publishing = store.withSavedFilesForPublication('project-a', publish);
    const rejected = expect(publishing).rejects.toMatchObject({ code: 'PUBLICATION_FILES_NOT_SAVED', message: '' });
    await vi.waitFor(() => expect(finishWrite).toBeDefined());
    store.setCurrentDocumentContent('NEWER_DRAFT');
    finishWrite();
    await rejected;
    expect(publish).not.toHaveBeenCalled();
    expect(store.unsavedFiles.get().has(path)).toBe(true);
    expect(store.currentDocument.get()?.value).toBe('NEWER_DRAFT');
  });

  it('publication refuses a mismatched project before writing anything', async () => {
    const store = await publicationDraft();
    const publish = vi.fn(async () => undefined);
    await expect(store.withSavedFilesForPublication('project-b', publish)).rejects.toMatchObject({
      code: 'PUBLICATION_SAVE_SCOPE_CHANGED',
      message: '',
    });
    expect(runtimeAdapterMock.writeFile).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it('publication stops after project navigation without saving the next file', async () => {
    const store = await publicationDraft();
    runtimeFiles.set('second.txt', 'SECOND');
    await store.loadRuntimeFiles();
    store.setDocumentContent('/home/project/second.txt', 'SECOND_DRAFT');

    let finishWrite!: () => void;
    runtimeAdapterMock.writeFile.mockImplementationOnce(async (filePath, content) => {
      await new Promise<void>((resolve) => {
        finishWrite = resolve;
      });
      runtimeFiles.set(filePath, content);
    });

    const publish = vi.fn(async () => undefined);
    const publishing = store.withSavedFilesForPublication('project-a', publish);
    const rejected = expect(publishing).rejects.toMatchObject({ code: 'FILE_SAVE_SCOPE_CHANGED' });
    await vi.waitFor(() => expect(finishWrite).toBeDefined());
    store.configureProject('project-b');
    finishWrite();
    await rejected;
    expect(publish).not.toHaveBeenCalled();
    expect(runtimeAdapterMock.writeFile).toHaveBeenCalledTimes(1);
  });

  it('publication refuses a runtime rebind even when the project stays the same', async () => {
    const store = await publicationDraft();

    let finishWrite!: () => void;
    runtimeAdapterMock.writeFile.mockImplementationOnce(async (filePath, content) => {
      await new Promise<void>((resolve) => {
        finishWrite = resolve;
      });
      runtimeFiles.set(filePath, content);
    });

    const publish = vi.fn(async () => undefined);
    const publishing = store.withSavedFilesForPublication('project-a', publish);
    const rejected = expect(publishing).rejects.toMatchObject({ code: 'FILE_SAVE_SCOPE_CHANGED' });
    await vi.waitFor(() => expect(finishWrite).toBeDefined());
    store.configureRuntime(
      { ...runtimeAdapterMock } as unknown as Parameters<WorkbenchStore['configureRuntime']>[0],
      'project-a',
    );
    finishWrite();
    await rejected;
    expect(publish).not.toHaveBeenCalled();
  });

  it.each(['wrong-before', 'wrong-after', 'missing-target'])(
    'publication rejects remote workspace mismatch: %s',
    async (scenario) => {
      const store = await publicationDraft();

      const status = vi
        .fn()
        .mockResolvedValueOnce({ id: scenario === 'wrong-before' ? 'other-workspace' : 'workspace-a' })
        .mockResolvedValue({ id: scenario === 'wrong-after' ? 'other-workspace' : 'workspace-a' });
      store.configureRuntime(
        { ...runtimeAdapterMock, mode: 'remote-kubernetes', getWorkspaceStatus: status } as unknown as Parameters<
          WorkbenchStore['configureRuntime']
        >[0],
        'project-a',
      );
      await store.loadRuntimeFiles();
      store.setCurrentDocumentContent('DRAFT');

      const publish = vi.fn(async () => undefined);
      await expect(
        store.withSavedFilesForPublication(
          'project-a',
          publish,
          scenario === 'missing-target' ? undefined : 'workspace-a',
        ),
      ).rejects.toMatchObject({ code: 'PUBLICATION_SAVE_WORKSPACE_CHANGED', message: '' });
      expect(publish).not.toHaveBeenCalled();

      if (scenario !== 'wrong-after') {
        expect(runtimeAdapterMock.writeFile).not.toHaveBeenCalled();
      }
    },
  );

  it('Overview redeploy saves and checks the exact persisted remote workspace before sending', async () => {
    const store = await publicationDraft();
    const status = vi.fn(async () => ({ id: 'workspace-a' }));
    store.configureRuntime(
      { ...runtimeAdapterMock, mode: 'remote-kubernetes', getWorkspaceStatus: status } as unknown as Parameters<
        WorkbenchStore['configureRuntime']
      >[0],
      'project-a',
    );
    await store.loadRuntimeFiles();
    store.setCurrentDocumentContent('DRAFT');

    const publish = vi.fn(async () => 'REMOTE_RESPONSE');
    const form = new FormData();
    form.set('intent', 'redeploy');
    form.set('deploymentId', 'deployment-a');

    const target = publicationSaveTarget('deployments', form, [
      { id: 'deployment-a', provider: 'static', workspaceId: 'workspace-a' },
    ]);
    expect(target).toBe('workspace-a');
    await expect(store.withSavedFilesForPublication('project-a', publish, target!)).resolves.toBe('REMOTE_RESPONSE');
    expect(status).toHaveBeenCalledTimes(2);
    expect(status).toHaveBeenCalledWith();
    expect(runtimeFiles.get('audit.txt')).toBe('DRAFT');
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it('publication of already clean files does not write and preserves the response', async () => {
    const store = await publicationDraft();
    await store.saveFile(path);
    runtimeAdapterMock.writeFile.mockClear();

    const publish = vi.fn(async () => 'RESPONSE');
    await expect(store.withSavedFilesForPublication('project-a', publish)).resolves.toBe('RESPONSE');
    expect(runtimeAdapterMock.writeFile).not.toHaveBeenCalled();
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it('preserves the draft when an optimistic save echo precedes a rejected write', async () => {
    const store = new WorkbenchStore();
    runtimeFiles.set('audit.txt', 'ORIGINAL');
    await store.loadRuntimeFiles();
    store.setCurrentDocumentContent('DRAFT');

    let rejectWrite!: (error: Error) => void;
    runtimeAdapterMock.writeFile.mockImplementationOnce(
      () =>
        new Promise<void>((_, reject) => {
          rejectWrite = reject;
        }),
    );

    const saving = store.saveFile(path);
    const rejected = expect(saving).rejects.toThrow('WRITE_FAILED');
    await vi.waitFor(() => expect(rejectWrite).toBeDefined());

    // A repeated editor change during the optimistic filesystem echo is not a persisted receipt.
    store.setCurrentDocumentContent('DRAFT');
    expect.soft(store.unsavedFiles.get().has(path)).toBe(true);
    rejectWrite(new Error('WRITE_FAILED'));
    await rejected;
    store.setDocuments(store.files.get());
    store.setSelectedFile(path);
    await Promise.resolve();
    expect(store.currentDocument.get()?.value).toBe('DRAFT');
    expect(store.unsavedFiles.get().has(path)).toBe(true);
    store.setCurrentDocumentContent('ORIGINAL');
    expect(store.unsavedFiles.get().has(path)).toBe(false);
    store.setCurrentDocumentContent('RETRY');
    await store.saveFile(path);
    expect(store.unsavedFiles.get().has(path)).toBe(false);
    expect(runtimeFiles.get('audit.txt')).toBe('RETRY');
  });

  it('does not mark a newer edit clean when an older save finishes', async () => {
    const store = new WorkbenchStore();
    runtimeFiles.set('audit.txt', 'ORIGINAL');
    await store.loadRuntimeFiles();
    store.setCurrentDocumentContent('FIRST');

    let finishWrite!: () => void;
    runtimeAdapterMock.writeFile.mockImplementationOnce(async (filePath, content) => {
      await new Promise<void>((resolve) => {
        finishWrite = resolve;
      });
      runtimeFiles.set(filePath, content);
    });

    const saving = store.saveFile(path);
    await vi.waitFor(() => expect(finishWrite).toBeDefined());
    store.setCurrentDocumentContent('SECOND');
    finishWrite();
    await saving;
    expect.soft(store.unsavedFiles.get().has(path)).toBe(true);
    store.setDocuments(store.files.get());
    expect(store.currentDocument.get()?.value).toBe('SECOND');
  });

  it('keeps the draft protected while another queued save is outstanding', async () => {
    const store = new WorkbenchStore();
    runtimeFiles.set('audit.txt', 'ORIGINAL');
    await store.loadRuntimeFiles();

    const finish: Array<() => void> = [];
    runtimeAdapterMock.writeFile.mockImplementation(async (filePath, content) => {
      await new Promise<void>((resolve) => {
        finish.push(resolve);
      });
      runtimeFiles.set(filePath, content);
    });
    store.setCurrentDocumentContent('A');

    const savingA = store.saveFile(path);
    await vi.waitFor(() => expect(finish).toHaveLength(1));
    store.setCurrentDocumentContent('B');

    const savingB = store.saveFile(path);
    store.setCurrentDocumentContent('A');
    finish[0]();
    await savingA;
    await vi.waitFor(() => expect(finish).toHaveLength(2));
    expect.soft(store.unsavedFiles.get().has(path)).toBe(true);
    store.setDocuments(store.files.get());
    expect.soft(store.currentDocument.get()?.value).toBe('A');
    finish[1]();
    await savingB;
    expect(store.unsavedFiles.get().has(path)).toBe(true);
    expect(store.currentDocument.get()?.value).toBe('A');
    runtimeAdapterMock.writeFile.mockImplementation(async (filePath, content) => {
      runtimeFiles.set(filePath, content);
    });
    await store.saveFile(path);
    expect(store.unsavedFiles.get().has(path)).toBe(false);
    expect(runtimeFiles.get('audit.txt')).toBe('A');
  });

  it('does not carry a pending receipt into another project at the same path', async () => {
    const store = new WorkbenchStore();
    store.configureProject('project-a');
    runtimeFiles.set('audit.txt', 'ORIGINAL');
    await store.loadRuntimeFiles();
    store.setCurrentDocumentContent('PROJECT-A-DRAFT');

    let finishWrite!: () => void;
    runtimeAdapterMock.writeFile.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        finishWrite = resolve;
      });
    });

    const saving = store.saveFile(path);
    const settled = saving.catch(() => undefined);
    await vi.waitFor(() => expect(finishWrite).toBeDefined());
    store.configureProject('project-b');
    runtimeFiles.set('audit.txt', 'PROJECT-B');
    await store.loadRuntimeFiles();
    store.setSelectedFile(path);
    store.setCurrentDocumentContent('PROJECT-B');
    expect(store.unsavedFiles.get().has(path)).toBe(false);
    finishWrite();
    await settled;
    expect(store.currentDocument.get()?.value).toBe('PROJECT-B');
    expect(store.unsavedFiles.get().has(path)).toBe(false);
  });

  it('keeps the remote project write destination across adapter reattachment and separates projects', () => {
    const store = new WorkbenchStore();
    const setRuntime = vi.spyOn(FilesStore.prototype, 'setRuntime');
    const first = { ...runtimeAdapterMock, mode: 'remote-kubernetes' as const };
    const reattached = { ...first };

    store.configureRuntime(first as never, 'project-a');
    expect(setRuntime).toHaveBeenLastCalledWith(first, 'remote-project:project-a');
    store.configureRuntime(reattached as never, 'project-a');
    expect(setRuntime).toHaveBeenLastCalledWith(reattached, 'remote-project:project-a');

    // Even if an injected adapter is reused, a changed project must rebind.
    store.configureRuntime(reattached as never, 'project-b');
    expect(setRuntime).toHaveBeenLastCalledWith(reattached, 'remote-project:project-b');
    store.configureRuntime(first as never, 'project-a');
    expect(setRuntime).toHaveBeenLastCalledWith(first, 'remote-project:project-a');
    expect(setRuntime).toHaveBeenCalledTimes(4);
  });

  it('preserves destination identity through provider runtime and project handoffs', () => {
    const store = new WorkbenchStore();
    const setRuntime = vi.spyOn(FilesStore.prototype, 'setRuntime');
    const remote = { ...runtimeAdapterMock, mode: 'remote-kubernetes' as const };

    for (const projectId of ['project-a', 'project-b', 'project-a']) {
      const adapter = { ...remote };
      store.configureRuntime(adapter as never, projectId);
      store.configureProject(projectId);
      expect.soft(setRuntime).toHaveBeenLastCalledWith(adapter, `remote-project:${projectId}`);
    }

    // A project-only reset must also retain the logical destination.
    store.configureProject('project-c');
    expect(setRuntime).toHaveBeenLastCalledWith(expect.anything(), 'remote-project:project-c');
  });

  it('keeps shared local and unknown destinations conservative', () => {
    const store = new WorkbenchStore();
    const setRuntime = vi.spyOn(FilesStore.prototype, 'setRuntime');
    const local = { ...runtimeAdapterMock };

    store.configureRuntime(local as never, 'project-a');
    expect(setRuntime).toHaveBeenLastCalledWith(local, undefined);
    store.configureRuntime({ ...local } as never, 'project-b');
    expect(setRuntime).toHaveBeenLastCalledWith(expect.anything(), undefined);
    store.configureRuntime({ ...local, mode: 'remote-kubernetes' } as never);
    expect(setRuntime).toHaveBeenLastCalledWith(expect.anything(), undefined);
  });

  it.each(['UNSAVED-A-UNIQUE', ''])('keeps a successful save %j over an older in-flight listing', async (saved) => {
    const store = new WorkbenchStore();
    runtimeFiles.set('audit.txt', 'PERSISTENCE-ORIGINAL');
    await store.loadRuntimeFiles();
    store.setSelectedFile(path);
    expect(store.currentDocument.get()?.value).toBe('PERSISTENCE-ORIGINAL');

    let release!: () => void;

    const held = new Promise<void>((resolve) => {
      release = resolve;
    });

    const snapshot = await runtimeAdapterMock.listFiles();
    runtimeAdapterMock.listFiles.mockImplementationOnce(async () => {
      await held;
      return snapshot;
    });

    const filesBeforeListing = store.files.get();
    const entryBeforeListing = filesBeforeListing[path];
    const refreshing = store.loadRuntimeFiles();
    store.setCurrentDocumentContent(saved);
    expect(store.unsavedFiles.get().has(path)).toBe(true);
    await store.saveCurrentDocument();
    expect(runtimeFiles.get('audit.txt')).toBe(saved);

    // Real nanostores writes replace both map and entry; the held snapshot stays intact.
    expect(store.files.get()).not.toBe(filesBeforeListing);
    expect(store.files.get()[path]).not.toBe(entryBeforeListing);
    expect(filesBeforeListing[path]).toBe(entryBeforeListing);
    expect(entryBeforeListing).toMatchObject({ content: 'PERSISTENCE-ORIGINAL' });
    expect(store.unsavedFiles.get().has(path)).toBe(false);
    release();
    await refreshing;
    expect.soft(store.files.get()[path]).toMatchObject({ content: saved });
    expect.soft(store.currentDocument.get()?.value).toBe(saved);
    expect(store.filesCount).toBe(1);
    runtimeFiles.set('audit.txt', 'LATER-EXTERNAL-UPDATE');
    await store.loadRuntimeFiles();
    expect(store.currentDocument.get()?.value).toBe('LATER-EXTERNAL-UPDATE');
  });

  it('keeps a concurrent creation absent from the listing and maintains file count', async () => {
    const store = new WorkbenchStore();
    runtimeFiles.set('audit.txt', 'ORIGINAL');
    await store.loadRuntimeFiles();

    let release!: () => void;

    const held = new Promise<void>((resolve) => {
      release = resolve;
    });

    const snapshot = await runtimeAdapterMock.listFiles();
    runtimeAdapterMock.listFiles.mockImplementationOnce(async () => {
      await held;
      return snapshot;
    });

    const refreshing = store.loadRuntimeFiles();
    await store.createFile('/home/project/new.txt', 'CREATED');
    release();
    await refreshing;
    expect(store.files.get()['/home/project/new.txt']).toMatchObject({ content: 'CREATED' });
    expect(store.filesCount).toBe(2);
  });

  it.each([false, true])('does not resurrect a concurrent deletion (folder: %s)', async (folder) => {
    const store = new WorkbenchStore();
    const deletedPath = folder ? '/home/project/nested/audit.txt' : path;
    runtimeFiles.set(folder ? 'nested/audit.txt' : 'audit.txt', 'ORIGINAL');
    await store.loadRuntimeFiles();

    let release!: () => void;

    const held = new Promise<void>((resolve) => {
      release = resolve;
    });

    const snapshot = await runtimeAdapterMock.listFiles();
    runtimeAdapterMock.listFiles.mockImplementationOnce(async () => {
      await held;
      return snapshot;
    });

    const refreshing = store.loadRuntimeFiles();

    if (folder) {
      await store.deleteFolder('/home/project/nested');
    } else {
      await store.deleteFile(path);
    }

    release();
    await refreshing;
    expect(store.files.get()[deletedPath]).toBeUndefined();
    expect(store.filesCount).toBe(0);
  });

  it('ignores a listing from a runtime replaced during the request', async () => {
    const store = new WorkbenchStore();
    runtimeFiles.set('audit.txt', 'OLD-RUNTIME');
    await store.loadRuntimeFiles();

    let release!: () => void;

    const held = new Promise<void>((resolve) => {
      release = resolve;
    });

    const snapshot = await runtimeAdapterMock.listFiles();
    runtimeAdapterMock.listFiles.mockImplementationOnce(async () => {
      await held;
      return snapshot;
    });

    const refreshing = store.loadRuntimeFiles();
    store.configureRuntime({ ...runtimeAdapterMock } as never);
    runtimeFiles.set('audit.txt', 'NEW-RUNTIME');
    await store.loadRuntimeFiles();
    release();
    await refreshing;
    expect(store.files.get()[path]).toMatchObject({ content: 'NEW-RUNTIME' });
    expect(store.currentDocument.get()?.value).toBe('NEW-RUNTIME');
    expect(store.filesCount).toBe(1);
  });

  it('keeps a failed save rejected and dirty while the old listing completes', async () => {
    const store = new WorkbenchStore();
    runtimeFiles.set('audit.txt', 'ORIGINAL');
    await store.loadRuntimeFiles();
    store.setSelectedFile(path);

    let release!: () => void;

    const held = new Promise<void>((resolve) => {
      release = resolve;
    });

    const snapshot = await runtimeAdapterMock.listFiles();
    runtimeAdapterMock.listFiles.mockImplementationOnce(async () => {
      await held;
      return snapshot;
    });

    const refreshing = store.loadRuntimeFiles();
    store.setCurrentDocumentContent('UNSAVED-DRAFT');
    runtimeAdapterMock.writeFile.mockRejectedValueOnce(new Error('write refused'));
    await expect(store.saveCurrentDocument()).rejects.toThrow('write refused');
    expect(runtimeFiles.get('audit.txt')).toBe('ORIGINAL');
    expect(store.unsavedFiles.get().has(path)).toBe(true);
    release();
    await refreshing;
    expect(store.files.get()[path]).toMatchObject({ content: 'ORIGINAL' });
    expect(store.currentDocument.get()?.value).toBe('UNSAVED-DRAFT');
    expect(store.unsavedFiles.get().has(path)).toBe(true);
  });

  it('does not carry project A files into B when A listing finishes late', async () => {
    const store = new WorkbenchStore();
    store.configureProject('listing-project-a');
    runtimeFiles.set('audit.txt', 'PROJECT-A');
    runtimeFiles.set('only-a.txt', 'ONLY-A');
    await store.loadRuntimeFiles();

    let release!: () => void;

    const held = new Promise<void>((resolve) => {
      release = resolve;
    });

    const snapshot = await runtimeAdapterMock.listFiles();
    runtimeAdapterMock.listFiles.mockImplementationOnce(async () => {
      await held;
      return snapshot;
    });

    const refreshingA = store.loadRuntimeFiles();
    store.configureProject(undefined);
    store.configureRuntime({ ...runtimeAdapterMock } as never);
    store.configureProject('listing-project-b');
    runtimeFiles.clear();
    runtimeFiles.set('audit.txt', 'PROJECT-B');
    runtimeFiles.set('only-b.txt', 'ONLY-B');
    await store.loadRuntimeFiles();
    release();
    await refreshingA;
    expect(store.files.get()[path]).toMatchObject({ content: 'PROJECT-B' });
    expect(store.files.get()['/home/project/only-a.txt']).toBeUndefined();
    expect(store.files.get()['/home/project/only-b.txt']).toMatchObject({ content: 'ONLY-B' });
    expect(store.currentDocument.get()?.value).toBe('PROJECT-B');
    expect(store.filesCount).toBe(2);
  });
});
