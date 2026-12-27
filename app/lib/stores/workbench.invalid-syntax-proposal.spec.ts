/** @vitest-environment jsdom */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkbenchStore } from './workbench';
import {
  StreamingMessageParser,
  type ActionCallbackData,
  type ArtifactCallbackData,
} from '~/lib/runtime/message-parser';
import * as validator from '~/services/agent/post-validate';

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
        id: 'ws-1',
        runtimeMode: 'remote-kubernetes' as const,
        status: 'running' as const,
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

vi.mock('./files', async () => {
  const { map } = await import('nanostores');

  return {
    FilesStore: class {
      /*
       * `setSelectedFile` interroge le contenu distant depuis #349. Une
       * doublure qui ne l'expose pas fait rejeter une promesse hors de tout
       * test — 44 « unhandled rejection » qui ne pointent aucune assertion.
       * Ici, rien à adopter : la doublure n'a pas de runtime.
       */
      adoptRemoteContent = vi.fn(async () => 'inchange' as const);
      files = map({});
      filesCount = 0;

      setRuntime = vi.fn();

      async reloadFromRuntime() {
        const nodes = await runtimeAdapterMock.listFiles('.');
        const nextFiles: Record<string, { type: 'file'; content: string; isBinary: boolean }> = {};

        for (const node of nodes) {
          nextFiles[`/home/project/${node.path.replace(/^\/+/, '')}`] = {
            type: 'file',
            content: node.content ?? '',
            isBinary: node.encoding === 'binary',
          };
        }

        this.filesCount = Object.keys(nextFiles).length;
        this.files.set(nextFiles);
      }

      getFile(filePath: string) {
        return this.files.get()[filePath];
      }

      isFileLocked() {
        return { locked: false as const };
      }

      async saveFile(filePath: string, content: string) {
        this.files.setKey(filePath, { type: 'file', content, isBinary: false });
      }

      getFileModifications() {
        return {};
      }

      getModifiedFiles() {
        return [];
      }

      resetFileModifications = vi.fn();
    },
  };
});

vi.mock('./editor', async () => {
  const { atom, map } = await import('nanostores');

  return {
    EditorStore: class {
      currentDocument = atom(undefined);
      selectedFile = atom(undefined);
      documents = map({});

      setDocuments = vi.fn();

      setSelectedFile(filePath: string | undefined) {
        this.selectedFile.set(filePath);
      }

      updateFile(filePath: string, value: string) {
        this.documents.setKey(filePath, { filePath, value, isBinary: false });
      }

      updateScrollPosition = vi.fn();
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

function artifactData(): ArtifactCallbackData {
  return {
    id: 'artifact-1',
    artifactId: 'artifact-1',
    messageId: 'assistant-1',
    title: 'Generated app',
    type: 'bundled',
  };
}

function fileAction(actionId: string, content: string, filePath = 'src/config.ts'): ActionCallbackData {
  return {
    artifactId: 'artifact-1',
    messageId: 'assistant-1',
    actionId,
    action: {
      type: 'file',
      filePath,
      content,
    },
  };
}

const stores: WorkbenchStore[] = [];
beforeEach(() => {
  runtimeFiles.clear();
  vi.clearAllMocks();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify({ proposals: [] }), { status: 200 })),
  );
});
afterEach(() => {
  for (const store of stores.splice(0)) {
    store.flushWorkspaceLogs();
  }
  vi.unstubAllGlobals();
});

describe('real proposal validation rejects malformed source without overwriting the original', () => {
  it('retains the malformed JSX proposal and original through rejected acceptance', async () => {
    const original = 'export default function App() { return <div>Original</div>; }';
    const proposed = 'export default function App() { return <div>{errors.message && {errors.message}}</div>; }';
    runtimeFiles.set('src/App.tsx', original);

    const store = new WorkbenchStore();
    stores.push(store);
    await store.loadRuntimeFiles('.');
    store.setAgentPatchReviewRequired(true);
    store.addArtifact(artifactData());

    const action = fileAction('invalid-file', proposed, 'src/App.tsx');
    store.addAction(action);
    await store._runAction(action, true);
    await store._runAction(action, false);

    const id = 'artifact-1:invalid-file';
    expect(store.agentPatchProposals.get()[id]).toMatchObject({ originalContent: original, proposedContent: proposed });
    runtimeAdapterMock.writeFile.mockClear();
    runtimeAdapterMock.createFile.mockClear();
    expect(await store.acceptAgentPatchProposal(id)).not.toBe('accepted');
    expect(store.agentPatchProposals.get()[id]).toMatchObject({
      status: 'failed',
      originalContent: original,
      proposedContent: proposed,
    });
    expect(runtimeFiles.get('src/App.tsx')).toBe(original);
    expect(runtimeAdapterMock.writeFile).not.toHaveBeenCalled();
    expect(runtimeAdapterMock.createFile).not.toHaveBeenCalled();
  });
});

describe('batch validation at artifact close', () => {
  async function closeBatch(fault?: Error) {
    const store = new WorkbenchStore();
    stores.push(store);
    store.setAgentPatchReviewRequired(true);
    store.addArtifact(artifactData());

    for (const name of ['Home', 'Blog', 'Contact']) {
      const source = !fault && name === 'Home' ? 'export const value = ;' : 'export const value = 1;';
      const action = fileAction(name, source, `src/pages/${name}.tsx`);
      await store._addAction(action);
      await store._runAction(action, true);
      await store._runAction(action, false);
    }

    const spy = fault && vi.spyOn(validator, 'validateGeneratedFiles').mockRejectedValueOnce(fault);

    try {
      store.updateArtifact(artifactData(), { closed: true });
      await new Promise<void>((done) => store.addToExecutionQueue(async () => done()));
    } finally {
      if (spy) {
        spy.mockRestore();
      }
    }

    return store;
  }

  it('attributes a real TSX syntax error only to the matching proposal', async () => {
    const store = await closeBatch();
    const rows = Object.values(store.agentPatchProposals.get());
    expect(rows.map((p) => p.status)).toEqual(['failed', 'pending', 'pending']);
    expect(rows[0].validationDiagnostic).toEqual({
      scope: 'file',
      stageKey: 'workbenchRuntime.patch.stage.validation',
      reasonKey: 'workbenchRuntime.patch.reason.syntax',
    });
    expect(rows[0].error).not.toContain('src/pages');
  });

  it.each([{}, { filePath: 'src/pages/Home.tsx' }])(
    'keeps all three pending on an unattributed failure (%j)',
    async (extra) => {
      const marker = 'SYNTHETIC_PRIVATE_MARKER';
      const store = await closeBatch(Object.assign(new Error(marker), { code: marker, ...extra }));
      const rows = Object.values(store.agentPatchProposals.get());
      expect(rows.map((p) => p.status)).toEqual(['pending', 'pending', 'pending']);

      for (const row of rows) {
        expect(row.validationDiagnostic).toEqual({
          scope: 'batch',
          stageKey: 'workbenchRuntime.patch.stage.validation',
          reasonKey: 'workbenchRuntime.patch.reason.unknown',
        });
        expect(await store.applyAutomaticAgentPatchProposal(row.id)).toBe('ignored');
      }
      store.flushWorkspaceLogs();
      expect(JSON.stringify(store.workspaceLogs.get())).not.toContain(marker);
      expect(
        JSON.stringify([rows.map((p) => [p.error, p.validationDiagnostic]), store.actionAlert.get()]),
      ).not.toContain(marker);
      expect(runtimeAdapterMock.writeFile).not.toHaveBeenCalled();
      expect(runtimeAdapterMock.createFile).not.toHaveBeenCalled();
    },
  );
});

it('keeps failed portfolio files failed in the runner when the model announces completion', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'agent-outcome-'));
  const pages = ['src/pages/Home.tsx', 'src/pages/Blog.tsx', 'src/pages/Contact.tsx'];
  const original = 'export default function Page() { return <main>Previous</main>; }';
  const invalid = 'export default function Page() { return <main>Changed</aside>; }';
  const store = new WorkbenchStore();
  stores.push(store);

  const start = vi.spyOn(store, 'startPreviewServer');
  const remember = runtimeFiles.set.bind(runtimeFiles);

  const diskWrite = vi.spyOn(runtimeFiles, 'set').mockImplementation((page, content) => {
    const target = resolve(directory, page);

    if (!target.startsWith(directory + sep)) {
      throw new Error('Unexpected fixture file');
    }

    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);

    return remember(page, content);
  });

  try {
    for (const page of pages) {
      runtimeFiles.set(page, original);
    }

    await store.loadRuntimeFiles('.');
    store.setAgentPatchReviewRequired(true);

    const parser = new StreamingMessageParser({
      callbacks: {
        onArtifactOpen: (data) => store.addArtifact(data),
        onActionOpen: (data) => store.addAction(data),
        onActionClose: (data) => store.runAction(data),
        onArtifactClose: (data) => store.updateArtifact(data, { closed: true }),
      },
    });

    const actions = pages.map((page) => `<boltAction type="file" filePath="${page}">${invalid}</boltAction>`);

    const output = parser.parse(
      'portfolio',
      `<boltArtifact id="portfolio" title="Portfolio">${actions.join('')}<boltAction type="start">npm run dev</boltAction></boltArtifact>Portfolio terminé, aperçu démarré.`,
    );
    expect(output).toContain('Portfolio terminé, aperçu démarré.');
    await store.attendreLaFinDesTaches();

    const proposals = Object.values(store.agentPatchProposals.get());
    expect(proposals).toHaveLength(3);

    // Batch validation can report one path first. Exercise the normal apply handler for the rest.
    for (const proposal of proposals) {
      if (proposal.status === 'pending') {
        expect(await store.applyAutomaticAgentPatchProposal(proposal.id)).toBe('failed');
      }
    }

    for (const proposal of Object.values(store.agentPatchProposals.get())) {
      expect(proposal.status).toBe('failed');
      expect(store.artifacts.get()[proposal.artifactId]?.runner.actions.get()[proposal.actionId]).toMatchObject({
        status: 'failed',
        executed: true,
      });
      expect(readFileSync(join(directory, proposal.relativePath), 'utf8')).toBe(original);
    }

    for (const [path] of [...runtimeAdapterMock.writeFile.mock.calls, ...runtimeAdapterMock.createFile.mock.calls]) {
      expect(pages).not.toContain(path);
    }
    expect(start).not.toHaveBeenCalled();
    expect(runtimeAdapterMock.streamCommand).not.toHaveBeenCalled();

    const retry = await store.retryAutomaticAgentPatchProposals(proposals.map(({ id }) => id));
    expect(retry.map(({ status }) => status)).toEqual(['failed', 'failed', 'failed']);
    expect(Object.keys(store.agentPatchProposals.get())).toHaveLength(3);

    const correctedActions = pages.map((page) =>
      fileAction(page, `export default function Page() { return <main>${page} corrected</main>; }`, page),
    );

    const correction = artifactData();
    store.addArtifact(correction);

    for (const action of correctedActions) {
      store.addAction(action);
      store.runAction(action);
    }
    await store.attendreLaFinDesTaches();

    for (const action of correctedActions) {
      expect(await store.applyAutomaticAgentPatchProposal(`${correction.artifactId}:${action.actionId}`)).toBe(
        'accepted',
      );
      expect(readFileSync(join(directory, action.actionId), 'utf8')).toContain(`${action.actionId} corrected`);
    }

    // Correcting files is not a receipt that the previous preview started.
    expect(start).not.toHaveBeenCalled();
  } finally {
    diskWrite.mockRestore();
    rmSync(directory, { recursive: true, force: true });
  }
});
