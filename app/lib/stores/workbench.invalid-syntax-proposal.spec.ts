/** @vitest-environment jsdom */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { useStore } from '@nanostores/react';
import { act, fireEvent, render, renderHook } from '@testing-library/react';
import JSZip from 'jszip';
import { createElement } from 'react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fileHistoryStore } from './fileHistory';
import { workbenchStore, WorkbenchStore } from './workbench';
import { AgentPatchReviewQueue } from '~/components/chat/AgentPatchReviewQueue';
import { useMessageParser } from '~/lib/hooks/useMessageParser';
import { createI18nInstance } from '~/lib/i18n/runtime';
import { identifiantDeLane } from '~/lib/runtime/agent-lane-writes';
import {
  StreamingMessageParser,
  type ActionCallbackData,
  type ArtifactCallbackData,
} from '~/lib/runtime/message-parser';
import { topologicallySortFileActions } from '~/lib/runtime/topological-apply';
import * as validator from '~/services/agent/post-validate';
import { canRetryAgentPatchAutomatically, shouldAutoApplyPatch } from '~/utils/agent-auto-apply';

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

it('streams the SaaS dashboard through chat and releases all 40 files together before auto-apply', async () => {
  const history = vi.spyOn(fileHistoryStore, 'capture');
  const archives: Map<string, string>[] = [];
  const replacements: boolean[] = [];
  const snapshots: { saved: number; body: FormData }[] = [];
  vi.mocked(fetch).mockImplementation(async (url, options) => {
    if (String(url).endsWith('/ide-panel/snapshots')) {
      snapshots.push({ saved: archives.length, body: options?.body as FormData });
      return Response.json({ ok: true, snapshot: { id: 'saved' } });
    }

    if (!String(url).endsWith('/files/import/zip')) {
      return Response.json({ proposals: [] });
    }

    const body = JSON.parse(String(options?.body));
    replacements.push(body.replaceExisting);

    const zip = await JSZip.loadAsync(body.zipBase64, { base64: true });
    const snapshot = new Map<string, string>();

    for (const file of Object.values(zip.files)) {
      if (!file.dir) {
        snapshot.set(file.name, await file.async('string'));
      }
    }
    archives.push(snapshot);

    return Response.json({
      files: [...snapshot].map(([path, content]) => ({ path, sizeBytes: new TextEncoder().encode(content).length })),
    });
  });

  const store = workbenchStore;
  store.configureProject('saas-local');
  stores.push(store);
  store.setAgentPatchReviewRequired(true);

  const start = vi.spyOn(store, 'startPreviewServer');
  const restart = vi.spyOn(store, 'restartPreviewServer').mockResolvedValue('started');
  const hook = renderHook(() => useMessageParser());
  const directory = mkdtempSync(join(tmpdir(), 'saas-'));

  const write = runtimeAdapterMock.writeFile.mockImplementation(async (path, content) => {
    const target = resolve(directory, path);

    if (!target.startsWith(directory + sep)) {
      throw new Error('Invalid fixture path');
    }

    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
    runtimeFiles.set(path, readFileSync(target, 'utf8'));
  });
  const files = new Map([
    ['src/server.ts', "import {billing} from './billing';\nexport const total = billing;"],
    ['src/App.test.tsx', "import App from './App';\nexport const test = App;"],
    ['README.md', '# Dashboard\n\n```ts\nconst example = ;\n```\n\n```sh\nnpm start\n```'],
    ['src/App.tsx', "import {total} from './server';\nexport default function App(){return <main>{total}</main>}"],
    ['src/billing.ts', 'export const billing = 42;'],
    ['index.html', '<div id="root"></div><script type="module" src="/src/main.tsx"></script>'],
    [
      'src/main.tsx',
      "import App from './App';\nimport {createRoot} from 'react-dom/client';\ncreateRoot(document.getElementById('root')!).render(<App />);",
    ],
    [
      'package.json',
      JSON.stringify({
        name: 'dashboard',
        private: true,
        scripts: { dev: 'vite', build: 'vite build', preview: 'vite preview' },
        dependencies: {
          typescript: '^5.5.0',
          '@vitejs/plugin-react': '^4.3.0',
          react: '^18.3.1',
          'react-dom': '^18.3.1',
          vite: '^5.4.0',
        },
      }),
    ],
    ...Array.from({ length: 32 }, (_, i): [string, string] => [`src/page${i}.ts`, `export const page = ${i};`]),
  ]);
  const eligible = () =>
    Object.values(store.agentPatchProposals.get()).filter((p) =>
      shouldAutoApplyPatch({ ...p, autoApplyEnabled: true }),
    );

  let content = '<boltArtifact id="saas" title="Dashboard">';

  async function feed(chunk: string, loading = true) {
    content += chunk;
    act(() =>
      hook.result.current.parseMessages(
        [
          {
            role: 'user',
            id: 'prompt',
            content: 'Créez un tableau de bord SaaS avec facturation, pages d’administration et analyses de projet',
          },
          { role: 'assistant', id: 'dashboard', content },
        ],
        loading,
      ),
    );
    await store.attendreLaFinDesTaches();
  }

  try {
    for (const [path, source] of files) {
      await feed(`<boltAction type="file" filePath="${path}">${source}</boltAction>`);
      expect(eligible().map((p) => p.relativePath)).toEqual([]);
    }

    const input = {
      messageId: 'dashboard',
      conversationId: 'conversation',
      turnIndex: 2,
      label: 'Dashboard',
      statistiques: { actions: 40 },
    };

    const first = store.creerLePointDeRestaurationDuTour(input);
    const concurrent = store.creerLePointDeRestaurationDuTour(input);
    await feed('<boltAction type="start">npm run dev</boltAction></boltArtifact>', false);
    store.finishStreamingFileActions(input.messageId);
    expect(start).not.toHaveBeenCalled();
    expect(archives).toHaveLength(0);
    expect(eligible()).toHaveLength(40);

    for (const { p } of topologicallySortFileActions(
      eligible().map((p) => ({ p, filePath: p.relativePath, content: p.proposedContent })),
    ).ordered) {
      expect(await store.applyAutomaticAgentPatchProposal(p.id)).toBe('accepted');
      expect(readFileSync(join(directory, p.relativePath), 'utf8')).toBe(files.get(p.relativePath) + '\n');
    }
    await vi.waitFor(() => expect(restart).toHaveBeenCalledTimes(1));
    expect(archives).toHaveLength(1);

    // A replacement clears the active chat, including concurrent messages recovered after a stale save.
    expect(replacements).toEqual([false]);
    expect(snapshots).toHaveLength(1);
    expect(
      history.mock.calls
        .filter(([, , source]) => source === 'agent')
        .map(([file]) => file.replace('/home/project/', ''))
        .sort(),
    ).toEqual([...files.keys()].sort());
    expect(snapshots[0].saved).toBe(1);
    expect(Object.fromEntries(snapshots[0].body.entries())).toMatchObject({
      intent: 'checkpoint',
      messageId: 'dashboard',
      conversationId: 'conversation',
      turnIndex: '2',
      statistiques: '{"actions":40}',
    });
    expect((await first).ok).toBe(true);
    expect((await concurrent).ok).toBe(true);
    await store.creerLePointDeRestaurationDuTour(input);
    expect(snapshots).toHaveLength(1);

    for (const [path, source] of files) {
      expect(archives[0].get(path)).toBe(source + '\n');
    }
    expect(
      write.mock.calls
        .filter(([path]) => files.has(path))
        .map(([path]) => path)
        .sort(),
    ).toEqual([...files.keys()].sort());
    expect(Object.values(store.artifacts.get()).find((a) => a.messageId === 'dashboard')?.confirmedWrites?.size).toBe(
      40,
    );
  } finally {
    hook.unmount();
    history.mockRestore();
    store.configureProject(undefined);
    restart.mockRestore();
    start.mockRestore();
    write.mockRestore();
    rmSync(directory, { recursive: true, force: true });
  }
});

it('keeps early start blocked and isolates real TypeScript errors from fenced documentation', async () => {
  const store = new WorkbenchStore();
  stores.push(store);
  store.setAgentPatchReviewRequired(true);

  const start = vi.spyOn(store, 'startPreviewServer');

  const parser = new StreamingMessageParser({
    callbacks: {
      onArtifactOpen: (data) => store.addArtifact(data, { batchReview: true }),
      onActionOpen: (data) => {
        if (data.action.type === 'file') {
          store.addAction(data);
        }
      },
      onActionClose: (data) => {
        if (data.action.type !== 'file') {
          store.addAction(data);
        }

        store.runAction(data);
      },
      onArtifactClose: (data) => store.updateArtifact(data, { closed: true }),
    },
  });

  const readme = '# Docs\n\n```ts\nconst bad: = 4;\n```';
  parser.parse(
    'mixed',
    `<boltArtifact id="mixed" title="Mixed"><boltAction type="start">npm run dev</boltAction><boltAction type="file" filePath="README.md">${readme}</boltAction><boltAction type="file" filePath="src/server.ts">const bad: = 4;</boltAction></boltArtifact>`,
  );
  await store.attendreLaFinDesTaches();

  const [docs, source] = Object.values(store.agentPatchProposals.get());
  expect(source.validationDiagnostic).toMatchObject({
    scope: 'file',
    reasonKey: 'workbenchRuntime.patch.reason.syntax',
  });
  expect(docs.validationDiagnostic).toBeUndefined();
  expect(await store.applyAutomaticAgentPatchProposal(docs.id)).toBe('accepted');
  expect(runtimeFiles.get('README.md')).toBe(readme + '\n');
  expect(await store.applyAutomaticAgentPatchProposal(source.id, true)).toBe('failed');
  expect(runtimeFiles.has('src/server.ts')).toBe(false);
  expect(start).not.toHaveBeenCalled();
  expect(runtimeAdapterMock.streamCommand).not.toHaveBeenCalled();
});

function chatBatch(store: WorkbenchStore, id: string) {
  const parser = new StreamingMessageParser({
    callbacks: {
      onArtifactOpen: (data) => store.addArtifact(data, { batchReview: true }),
      onActionOpen: (data) => store.addAction(data),
      onActionClose: (data) => store.runAction(data),
      onArtifactClose: (data) => store.updateArtifact(data, { closed: true }),
    },
  });

  let input = '<boltArtifact id="batch" title="Batch">';

  return {
    feed(chunk: string) {
      input += chunk;
      return parser.parse(id, input);
    },
    close() {
      return this.feed('<boltAction type="start">npm run dev</boltAction></boltArtifact>After');
    },
    finish: () => parser.fermerArtefactsOuverts(id),
    rows: () => Object.values(store.agentPatchProposals.get()).filter((p) => p.messageId === id),
  };
}

const generated = (path: string, source: string) => `<boltAction type="file" filePath="${path}">${source}</boltAction>`;
const server = generated('src/server.ts', 'export const value = 42;');

function reviewedStore() {
  runtimeFiles.set('package.json', JSON.stringify({ name: 'existing', scripts: { dev: 'node src/server.ts' } }));

  const store = new WorkbenchStore();
  stores.push(store);
  store.setAgentPatchReviewRequired(true);

  return store;
}

it.each(['queued', 'stream', 'closed', 'mkdir'])(
  'Stop at %s prevents a queued write and never blocks the next turn',
  async (phase) => {
    const store = reviewedStore();
    const restart = vi.spyOn(store, 'restartPreviewServer').mockResolvedValue('started');
    const batch = chatBatch(store, 'first');
    batch.feed(server);

    if (phase !== 'queued') {
      await store.attendreLaFinDesTaches();
    }

    if (phase === 'closed' || phase === 'mkdir') {
      batch.close();
      await store.attendreLaFinDesTaches();
    }

    if (phase === 'mkdir') {
      runtimeAdapterMock.createDirectory.mockImplementationOnce(async () => store.abortAllActions());
      expect(await store.applyAutomaticAgentPatchProposal(batch.rows()[0].id)).toBe('ignored');
    } else {
      store.abortAllActions();

      if (phase !== 'closed') {
        batch.close();
      }
    }

    await store.attendreLaFinDesTaches();

    for (const row of batch.rows()) {
      expect(await store.applyAutomaticAgentPatchProposal(row.id, true)).toBe('ignored');
    }
    expect(runtimeAdapterMock.writeFile).not.toHaveBeenCalled();
    expect(restart).not.toHaveBeenCalled();

    const next = chatBatch(store, 'next');
    next.feed(server);
    next.close();
    await store.attendreLaFinDesTaches();
    expect(next.rows()).toHaveLength(1);
    expect(await store.applyAutomaticAgentPatchProposal(next.rows()[0].id)).toBe('accepted');
    expect(runtimeFiles.get('src/server.ts')).toBe('export const value = 42;\n');
    await vi.waitFor(() => expect(restart).toHaveBeenCalledTimes(1));
  },
);

it('keeps incremental prose and progress but only completes file actions after readback, including cycles', async () => {
  const store = reviewedStore();
  const batch = chatBatch(store, 'cycle');
  const docs = '# Guide\n\n~~~sh\nnpm run dev\n~~~\n\n```tsx\nconst x: = ;\n```';
  batch.feed(generated('src/a.ts', "import './b'; export const a=1;"));
  await store.attendreLaFinDesTaches();

  const [first] = batch.rows();
  const runner = store.artifacts.get()[first.artifactId].runner;
  expect(runner.actions.get()[first.actionId].status).not.toBe('complete');
  expect(batch.rows()).toHaveLength(1);
  batch.feed(generated('README.md', docs) + generated('src/b.ts', "import './a'; export const b=1;"));
  expect(batch.close()).toContain('After');
  await store.attendreLaFinDesTaches();

  const restart = vi.spyOn(store, 'restartPreviewServer').mockResolvedValue('started');

  for (const p of batch.rows()) {
    expect(await store.applyAutomaticAgentPatchProposal(p.id)).toBe('accepted');
    expect(runner.actions.get()[p.actionId].status).toBe('complete');
  }
  expect(runtimeFiles.get('README.md')).toBe(docs + '\n');
  await vi.waitFor(() => expect(restart).toHaveBeenCalledTimes(1));
});

it.each(['refused', 'lost'])(
  'retains confirmed bytes on %s write and permits a fresh generation of the failed path',
  async (failure) => {
    const store = reviewedStore();
    const restart = vi.spyOn(store, 'restartPreviewServer').mockResolvedValue('started');
    const batch = chatBatch(store, 'failure');
    batch.feed(generated('README.md', 'keep') + server);
    batch.close();
    await store.attendreLaFinDesTaches();

    const [docs, source] = batch.rows();
    expect(await store.applyAutomaticAgentPatchProposal(docs.id)).toBe('accepted');
    runtimeAdapterMock.writeFile.mockImplementationOnce(async (path, content) => {
      if (failure === 'lost') {
        runtimeFiles.set(path, content);
      }

      throw new Error('write not acknowledged');
    });
    expect(await store.applyAutomaticAgentPatchProposal(source.id)).toBe('failed');
    expect(runtimeFiles.get('README.md')).toBe('keep\n');
    expect(runtimeAdapterMock.writeFile).toHaveBeenCalledTimes(2);
    expect(store.artifacts.get()[source.artifactId].confirmedWrites?.size).toBe(1);
    expect(restart).not.toHaveBeenCalled();

    if (failure === 'lost') {
      return;
    }

    const next = chatBatch(store, 'retry');
    next.feed(server);
    next.close();
    await store.attendreLaFinDesTaches();
    expect(next.rows()).toHaveLength(1);
    expect(await store.applyAutomaticAgentPatchProposal(next.rows()[0].id)).toBe('accepted');
    await vi.waitFor(() => expect(restart).toHaveBeenCalledTimes(1));
  },
);

it.each(['refusal', 'lost ack'])(
  'never restarts the old project on archive %s, never repeats the upload',
  async (mode) => {
    const store = reviewedStore();
    store.configureProject('storage');

    const restart = vi.spyOn(store, 'restartPreviewServer').mockResolvedValue('started');

    let requests = 0;
    vi.mocked(fetch).mockImplementation(async (url) => {
      if (!String(url).endsWith('/files/import/zip')) {
        return Response.json({ proposals: [] });
      }

      requests++;

      if (mode === 'lost ack') {
        throw new Error('network timeout');
      }

      return new Response(null, { status: 403 });
    });

    const batch = chatBatch(store, 'storage');
    batch.feed(server);
    batch.close();
    await store.attendreLaFinDesTaches();
    expect(await store.applyAutomaticAgentPatchProposal(batch.rows()[0].id)).toBe('accepted');
    await vi.waitFor(() => expect(store.actionAlert.get()?.type).toBe('error'));
    expect(runtimeFiles.get('src/server.ts')).toContain('42');
    expect(requests).toBe(1);
    expect(restart).not.toHaveBeenCalled();
    expect(runtimeAdapterMock.writeFile).toHaveBeenCalledTimes(1);
    store.configureProject(undefined);
  },
);

it('never launches the existing project after a truncated source, even if its prefix parses', async () => {
  const store = reviewedStore();
  const restart = vi.spyOn(store, 'restartPreviewServer').mockResolvedValue('started');
  const batch = chatBatch(store, 'partial');
  batch.feed(
    '<boltAction type="start">npm run dev</boltAction><boltAction type="file" filePath="src/server.ts">export const value = 4;',
  );
  batch.finish();
  await store.attendreLaFinDesTaches();
  expect(batch.rows()[0].tronquee).toBe(true);
  expect(await store.applyAutomaticAgentPatchProposal(batch.rows()[0].id, true)).toBe('ignored');
  expect(runtimeFiles.has('src/server.ts')).toBe(false);
  expect(restart).not.toHaveBeenCalled();
});

it('allows only explicit network recovery to reopen a stopped review batch', async () => {
  const store = reviewedStore();
  const restart = vi.spyOn(store, 'restartPreviewServer').mockResolvedValue('started');
  const first = chatBatch(store, 'recovery');
  first.feed(server);
  await store.attendreLaFinDesTaches();
  store.abortAllActions();
  first.finish();
  await store.attendreLaFinDesTaches();
  expect(runtimeFiles.has('src/server.ts')).toBe(false);
  store.autoriserLaReprise('recovery');

  const next = chatBatch(store, 'recovery');
  next.feed(server);
  next.close();
  await store.attendreLaFinDesTaches();
  expect(next.rows()).toHaveLength(1);
  expect(await store.applyAutomaticAgentPatchProposal(next.rows()[0].id)).toBe('accepted');
  await vi.waitFor(() => expect(restart).toHaveBeenCalledTimes(1));
});

it('does not restart a stale project after the confirmed file disappears from the tree', async () => {
  const store = reviewedStore();
  const restart = vi.spyOn(store, 'restartPreviewServer').mockResolvedValue('started');
  const batch = chatBatch(store, 'stale');
  batch.feed(server);
  batch.close();
  await store.attendreLaFinDesTaches();
  runtimeAdapterMock.readFile.mockImplementationOnce(async (path) => {
    const content = runtimeFiles.get(path)!;
    runtimeFiles.set(path, 'export const value = 13;\n');

    return { content, encoding: 'utf8' };
  });
  expect(await store.applyAutomaticAgentPatchProposal(batch.rows()[0].id)).toBe('accepted');
  await vi.waitFor(() => expect(store.actionAlert.get()?.type).toBe('error'));
  expect(restart).not.toHaveBeenCalled();
  expect(runtimeFiles.get('src/server.ts')).toContain('13');
});

it('rejecting every generated file cannot start the old application as the new batch', async () => {
  const store = reviewedStore();
  const restart = vi.spyOn(store, 'restartPreviewServer').mockResolvedValue('started');
  const batch = chatBatch(store, 'reject');
  batch.feed(server);
  batch.close();
  await store.attendreLaFinDesTaches();
  await store.rejectAgentPatchProposal(batch.rows()[0].id);
  await vi.waitFor(() => expect(store.actionAlert.get()?.type).toBe('error'));
  expect(restart).not.toHaveBeenCalled();
  expect(runtimeAdapterMock.writeFile).not.toHaveBeenCalled();
});

it('a late dependency cannot revive an importer superseded by a newer confirmed generation', async () => {
  const store = reviewedStore();
  store.configureProject('late');
  await store.loadRuntimeFiles();

  const old = chatBatch(store, 'old');
  old.feed(generated('src/server.ts', "import './billing'; export const value=1;"));
  old.close();
  await store.attendreLaFinDesTaches();

  const [failed] = old.rows();
  expect(failed.status).toBe('failed');

  const next = chatBatch(store, 'new');
  next.feed(generated('src/billing.ts', 'export const plan=3;') + server);
  next.close();
  await store.attendreLaFinDesTaches();

  const [billing, updated] = next.rows();
  expect(await store.applyAutomaticAgentPatchProposal(billing.id)).toBe('accepted');
  expect(store.agentPatchProposals.get()[failed.id]?.status).not.toBe('pending');
  expect(await store.applyAutomaticAgentPatchProposal(updated.id)).toBe('accepted');
  await store.loadRuntimeFiles();
  expect(await store.applyAutomaticAgentPatchProposal(failed.id, true)).toBe('ignored');
  expect(runtimeFiles.get('src/server.ts')).toContain('42');
  store.configureProject(undefined);
});

it('Stop between writes keeps the first receipt, drops the untouched file and cancels launch', async () => {
  const store = reviewedStore();
  const restart = vi.spyOn(store, 'restartPreviewServer').mockResolvedValue('started');
  const batch = chatBatch(store, 'half');
  batch.feed(generated('README.md', 'confirmed') + server);
  batch.close();
  await store.attendreLaFinDesTaches();

  const [first, second] = batch.rows();
  expect(await store.applyAutomaticAgentPatchProposal(first.id)).toBe('accepted');
  store.abortAllActions();
  expect(await store.applyAutomaticAgentPatchProposal(second.id)).toBe('ignored');
  expect(runtimeFiles.get('README.md')).toBe('confirmed\n');
  expect(runtimeFiles.has('src/server.ts')).toBe(false);
  expect([...store.artifacts.get()[first.artifactId].confirmedWrites!.keys()]).toEqual(['README.md']);
  expect(restart).not.toHaveBeenCalled();
});

it('Stop after dispatch cannot undo a physical write or convert a late ACK into completion', async () => {
  const store = reviewedStore();
  const restart = vi.spyOn(store, 'restartPreviewServer').mockResolvedValue('started');
  const batch = chatBatch(store, 'in-flight');
  batch.feed(server);
  batch.close();
  await store.attendreLaFinDesTaches();

  const [row] = batch.rows();
  runtimeAdapterMock.writeFile.mockImplementationOnce(async (file, content) => {
    runtimeFiles.set(file, content);
    store.abortAllActions();
  });
  expect(await store.applyAutomaticAgentPatchProposal(row.id)).toBe('ignored');
  expect(runtimeFiles.get('src/server.ts')).toContain('42');
  expect(runtimeAdapterMock.writeFile).toHaveBeenCalledTimes(1);
  expect(store.artifacts.get()[row.artifactId].confirmedWrites?.size).toBe(0);
  expect(store.artifacts.get()[row.artifactId].runner.actions.get()[row.actionId].status).toBe('aborted');
  expect(restart).not.toHaveBeenCalled();
});

it.each(['command', 'directory', 'normal'])('coordinates batch Stop with build phase %s', async (phase) => {
  const store = reviewedStore();
  const restart = vi.spyOn(store, 'restartPreviewServer').mockResolvedValue('started');
  const batch = chatBatch(store, 'building');
  batch.feed(server);
  batch.close();
  await store.attendreLaFinDesTaches();

  const [proposal] = batch.rows();
  const runner = store.artifacts.get()[proposal.artifactId].runner;

  const build: ActionCallbackData = {
    messageId: proposal.messageId,
    artifactId: proposal.artifactId,
    actionId: 'build',
    action: { type: 'build', content: '' },
  };

  let release!: () => void;

  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });

  const statuses: string[] = [];

  const unsubscribe = store.deployAlert.subscribe((alert) => {
    if (alert?.buildStatus) {
      statuses.push(alert.buildStatus);
    }
  });

  try {
    runtimeAdapterMock.runCommand.mockImplementationOnce(async () => {
      if (phase === 'command') {
        await gate;
      }

      return { exitCode: 0, output: 'compiled' };
    });

    if (phase === 'directory') {
      runtimeAdapterMock.listFiles.mockImplementationOnce(async () => {
        await gate;
        return [];
      });
    }

    runner.addAction(build);

    const running = runner.runAction(build);
    await vi.waitFor(() =>
      expect(phase === 'command' ? runtimeAdapterMock.runCommand : runtimeAdapterMock.listFiles).toHaveBeenCalledTimes(
        1,
      ),
    );

    if (phase === 'normal') {
      await running;
      expect(statuses).toEqual(['running', 'complete']);
      expect(runner.buildOutput?.output).toBe('compiled');
      expect(runner.actions.get().build.status).toBe('complete');

      return;
    }

    store.abortAllActions();
    await running;
    release();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(await store.applyAutomaticAgentPatchProposal(proposal.id)).toBe('ignored');
    expect(runtimeAdapterMock.writeFile).not.toHaveBeenCalled();
    expect(runtimeAdapterMock.createFile).not.toHaveBeenCalled();
    expect(restart).not.toHaveBeenCalled();
    expect(runtimeAdapterMock.runCommand).toHaveBeenCalledTimes(1);
    expect(runtimeAdapterMock.listFiles).toHaveBeenCalledTimes(phase === 'command' ? 0 : 1);
    expect(runner.actions.get().build.status).toBe('aborted');
    expect(runner.buildOutput).toBeUndefined();
    expect(statuses).toEqual(['running']);
  } finally {
    release();
    unsubscribe();
  }
});

const checkpointInput = (messageId: string) => ({ messageId, label: 'Dashboard', statistiques: { actions: 1 } });

it.each(['forbidden', 'lost', 'malformed', 'quota'])('surfaces %s without replaying a checkpoint', async (reason) => {
  const store = reviewedStore();
  store.configureProject('checkpoint-failure');

  let calls = 0;
  vi.mocked(fetch).mockImplementation(async (url) => {
    if (!String(url).endsWith('/ide-panel/snapshots')) {
      return Response.json({ proposals: [] });
    }

    calls++;

    if (reason === 'lost') {
      throw new Error('Lost acknowledgement');
    }

    if (reason === 'malformed') {
      return Response.json({ ok: true });
    }

    if (reason === 'quota') {
      return Response.json({}, { status: 429, headers: { 'Retry-After': '120' } });
    }

    return Response.json({}, { status: 403 });
  });

  const input = checkpointInput('failed');
  store.finishStreamingFileActions(input.messageId);

  const task = store.creerLePointDeRestaurationDuTour(input);
  expect(store.creerLePointDeRestaurationDuTour(input)).toBe(task);
  await expect(task).rejects.toThrow();
  await expect(store.creerLePointDeRestaurationDuTour(input)).rejects.toThrow();
  expect(store.actionAlert.get()).toMatchObject({
    type: 'warning',
    description: expect.stringMatching(/restore point|point de restauration/i),
  });

  if (reason === 'quota') {
    store.finishStreamingFileActions('next');
    await expect(store.creerLePointDeRestaurationDuTour(checkpointInput('next'))).rejects.toMatchObject({
      code: 'CHECKPOINT_RETRY_AFTER',
      message: expect.stringMatching(/restore point|point de restauration/i),
    });
  }

  expect(calls).toBe(1);
  store.configureProject(undefined);
});

it.each(['stop', 'project', 'refused', 'saved'])(
  'gates a turn checkpoint on a delayed ZIP receipt: %s',
  async (outcome) => {
    const store = reviewedStore();
    store.configureProject('delayed');

    const restart = vi.spyOn(store, 'restartPreviewServer').mockResolvedValue('started');

    let release!: () => void;

    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    let requested = false;

    const ids: string[] = [];
    vi.mocked(fetch).mockImplementation(async (url, options) => {
      if (String(url).endsWith('/ide-panel/snapshots')) {
        ids.push(String((options?.body as FormData).get('messageId')));
        return Response.json({ snapshot: { id: 's1' } });
      }

      if (!String(url).endsWith('/files/import/zip')) {
        return Response.json({ proposals: [] });
      }

      requested = true;
      await gate;

      if (outcome === 'refused') {
        return Response.json({}, { status: 403 });
      }

      const zip = await JSZip.loadAsync(JSON.parse(String(options?.body)).zipBase64, { base64: true });

      const files = await Promise.all(
        Object.values(zip.files)
          .filter((f) => !f.dir)
          .map(async (f) => ({ path: f.name, sizeBytes: (await f.async('uint8array')).length })),
      );

      return Response.json({ files });
    });

    try {
      const turn = store.creerLePointDeRestaurationDuTour(checkpointInput('delayed'));
      const batch = chatBatch(store, 'delayed');
      batch.feed(server);
      batch.close();
      store.finishStreamingFileActions('delayed');
      await store.attendreLaFinDesTaches();
      expect(await store.applyAutomaticAgentPatchProposal(batch.rows()[0].id)).toBe('accepted');
      await vi.waitFor(() => expect(requested).toBe(true));
      expect(ids).toEqual([]);

      if (outcome === 'stop') {
        store.abortAllActions();
      }

      if (outcome === 'project') {
        store.configureProject('different');
      }

      release();
      expect((await turn).ok).toBe(outcome === 'saved');
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(ids).toEqual(outcome === 'saved' ? ['delayed'] : []);

      if (outcome !== 'saved') {
        expect(restart).not.toHaveBeenCalled();
      }

      if (outcome === 'refused') {
        expect(store.actionAlert.get()?.type).toBe('error');
      }
    } finally {
      release();
      store.abortAllActions();
      store.configureProject(undefined);
      restart.mockRestore();
    }
  },
);

it('checkpoints both lanes together after the last archive, including lane-only turns', async () => {
  const store = reviewedStore();
  store.configureProject('lane-project');

  const restart = vi.spyOn(store, 'restartPreviewServer').mockResolvedValue('started');
  const events: string[] = [];
  vi.mocked(fetch).mockImplementation(async (url, options) => {
    if (String(url).endsWith('/ide-panel/snapshots')) {
      events.push(String((options?.body as FormData).get('messageId')));
      return Response.json({ snapshot: { id: 'saved' } });
    }

    if (!String(url).endsWith('/files/import/zip')) {
      return Response.json({ proposals: [] });
    }

    const zip = await JSZip.loadAsync(JSON.parse(String(options?.body)).zipBase64, { base64: true });

    const files = await Promise.all(
      Object.values(zip.files)
        .filter((f) => !f.dir)
        .map(async (f) => ({ path: f.name, sizeBytes: (await f.async('uint8array')).length })),
    );
    events.push('zip');

    return Response.json({ files });
  });

  try {
    const a = chatBatch(store, identifiantDeLane('owner', 'backend'));
    const b = chatBatch(store, identifiantDeLane('owner', 'frontend'));
    a.feed(generated('src/a.ts', 'export const a = 1;'));
    b.feed(generated('src/b.ts', 'export const b = 2;'));
    a.close();
    b.close();
    store.finishStreamingFileActions('owner');
    await store.attendreLaFinDesTaches();
    expect(await store.applyAutomaticAgentPatchProposal(a.rows()[0].id)).toBe('accepted');
    await vi.waitFor(() => expect(restart).toHaveBeenCalledTimes(1));
    expect(events).toEqual(['zip']);
    expect(await store.applyAutomaticAgentPatchProposal(b.rows()[0].id)).toBe('accepted');
    await vi.waitFor(() => expect(events).toEqual(['zip', 'zip', 'owner']));
    store.finishStreamingFileActions('owner');
    await store.attendreLaFinDesTaches();
    expect(events).toEqual(['zip', 'zip', 'owner']);
  } finally {
    store.abortAllActions();
    store.configureProject(undefined);
    restart.mockRestore();
  }
});

it.each(['same', 'later'])(
  'Stop in the %s turn retires Retry but preserves failed evidence until regeneration',
  async (turn) => {
    const store = reviewedStore();
    const restart = vi.spyOn(store, 'restartPreviewServer').mockResolvedValue('started');
    const first = chatBatch(store, 'failed-A');
    first.feed(server);
    first.close();
    await store.attendreLaFinDesTaches();

    const [original] = first.rows();
    runtimeAdapterMock.writeFile.mockRejectedValueOnce(new Error('write refused'));
    expect(await store.applyAutomaticAgentPatchProposal(original.id)).toBe('failed');

    const [failed] = first.rows();
    expect(canRetryAgentPatchAutomatically(failed)).toBe(true);

    if (turn === 'later') {
      const second = chatBatch(store, 'pending-B');
      second.feed(generated('README.md', 'cancel me'));
      second.close();
      await store.attendreLaFinDesTaches();
      expect(second.rows()[0].status).toBe('pending');
    }

    const controller = store.artifacts.get()[failed.artifactId].batchController;
    const changes = vi.fn();
    const unsubscribe = store.agentPatchProposals.listen(changes);
    const language = turn === 'same' ? 'fr' : 'en';

    function QUEUE() {
      const proposals = Object.values(useStore(store.agentPatchProposals));
      return createElement(AgentPatchReviewQueue, { proposals });
    }

    const ui = render(createElement(I18nextProvider, { i18n: createI18nInstance(language) }, createElement(QUEUE)));

    try {
      fireEvent.click(ui.container.querySelector('summary')!);
      await ui.findByRole('button', { name: language === 'fr' ? 'Réessayer cette modification' : 'Retry this change' });
      act(() => {
        store.abortAllActions();
        store.abortAllActions();
      });
      expect(ui.queryByRole('button')).toBeNull();
      expect(ui.container.textContent).toContain(
        language === 'fr' ? 'repartir des fichiers actuels' : 'regenerate them from your current files',
      );
    } finally {
      unsubscribe();
      ui.unmount();
    }
    expect(controller?.signal.aborted).toBe(true);
    expect(store.artifacts.get()[failed.artifactId].batchController).toBe(controller);

    const [retained] = first.rows();
    expect(retained).toMatchObject({ status: 'failed', error: failed.error, proposedContent: failed.proposedContent });

    const results = await store.retryAutomaticAgentPatchProposals([failed.id]);
    expect({ eligible: canRetryAgentPatchAutomatically(retained), results }).toEqual({ eligible: false, results: [] });
    expect(changes).toHaveBeenCalledTimes(1);
    expect(await store.acceptAgentPatchProposal(failed.id)).toBe('ignored');
    await store.attendreLaFinDesTaches();
    expect(runtimeAdapterMock.writeFile).toHaveBeenCalledTimes(1);
    expect(restart).not.toHaveBeenCalled();

    const fresh = chatBatch(store, 'regenerated-C');
    fresh.feed(server);
    fresh.close();
    await store.attendreLaFinDesTaches();
    expect(fresh.rows()).toHaveLength(1);
    expect(await store.applyAutomaticAgentPatchProposal(fresh.rows()[0].id)).toBe('accepted');
    expect(first.rows()).toEqual([]);
    expect(runtimeAdapterMock.writeFile).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(restart).toHaveBeenCalledTimes(1));
  },
);

it('a dependency arriving after Stop cannot requeue an old failure or write its importer', async () => {
  const store = reviewedStore();
  store.configureProject('stopped-import');
  await store.loadRuntimeFiles();

  const batch = chatBatch(store, 'waiting-A');
  batch.feed(generated('src/server.ts', "import './billing'; export const value=1;"));
  batch.close();
  await store.attendreLaFinDesTaches();

  const [failed] = batch.rows();
  expect(failed.status).toBe('failed');
  expect(failed.missingImport).toBeTruthy();
  store.abortAllActions();
  runtimeFiles.set('src/billing.ts', 'export const plan=3;');
  await store.loadRuntimeFiles();
  await store.attendreLaFinDesTaches();
  expect(batch.rows()[0]).toMatchObject({ status: 'failed', stopped: true });
  expect(batch.rows()[0].dependencyRetryFingerprint).toBeUndefined();
  expect(await store.applyAutomaticAgentPatchProposal(failed.id, true)).toBe('ignored');
  expect(runtimeAdapterMock.writeFile).not.toHaveBeenCalled();
  store.configureProject(undefined);
});

it('manual Stop preserves a closed proposal for review while the next file is incomplete', async () => {
  const store = reviewedStore();
  const batch = chatBatch(store, 'manual-stop');
  batch.feed(generated('finished.txt', 'Complete') + '<boltAction type="file" filePath="unfinished.txt">Partial');
  await store.attendreLaFinDesTaches();

  const [closed] = batch.rows();
  expect(closed.relativePath).toBe('finished.txt');
  store.abortAllActions({ manualStop: true });
  batch.finish();
  await store.attendreLaFinDesTaches();
  expect(batch.rows()).toMatchObject([{ id: closed.id, stopped: true, proposedContent: 'Complete\n' }]);
  expect(await store.applyAutomaticAgentPatchProposal(closed.id, true)).toBe('ignored');
  expect(runtimeAdapterMock.writeFile).not.toHaveBeenCalled();
});

it.each(['same batch', 'next batch', 'absent'])('React staged import — %s', async (arrival) => {
  const store = new WorkbenchStore();
  stores.push(store);
  store.configureProject('react-fixture');
  store.setAgentPatchReviewRequired(true);
  await store.loadRuntimeFiles();
  vi.spyOn(store, 'startPreviewServer').mockResolvedValue(undefined);
  vi.spyOn(store, 'restartPreviewServer').mockResolvedValue('started');

  const app = "import Card from './Card';\nexport default function App() { return <Card />; }";
  const card = 'export default function Card() { return <p>Bonjour</p>; }';
  const first = chatBatch(store, 'first');
  first.feed(generated('src/App.tsx', app));
  await store.attendreLaFinDesTaches();
  expect(first.rows()).toMatchObject([{ status: 'pending' }]);
  expect(shouldAutoApplyPatch({ ...first.rows()[0], autoApplyEnabled: true })).toBe(false);
  expect(runtimeFiles.size).toBe(0);

  if (arrival === 'same batch') {
    first.feed(generated('src/Card.tsx', card));
  }

  first.feed('</boltArtifact>');
  await store.attendreLaFinDesTaches();
  expect(runtimeFiles.size).toBe(0);

  if (arrival !== 'same batch') {
    expect(first.rows()).toMatchObject([
      { status: 'failed', missingImport: { filePath: 'src/App.tsx', importSpecifier: './Card' } },
    ]);
    await store.acceptAllAgentPatchProposals();
    await store.loadRuntimeFiles();
    expect(first.rows()[0].status).toBe('failed');
    expect(runtimeFiles.size).toBe(0);

    if (arrival === 'absent') {
      return;
    }

    const second = chatBatch(store, 'second');
    second.feed(generated('src/Card.tsx', card) + '</boltArtifact>');
    await store.attendreLaFinDesTaches();
    await store.acceptAllAgentPatchProposals();
    expect([...runtimeFiles.keys()]).toEqual(['src/Card.tsx']);
    expect(first.rows()[0].status).toBe('pending');
  }

  expect(shouldAutoApplyPatch({ ...first.rows()[0], autoApplyEnabled: true })).toBe(true);
  await store.acceptAllAgentPatchProposals();
  // A new project can also receive Vite metadata. Compare the two React files in write order.
  const reactFiles = [...runtimeFiles.entries()].filter(([path]) => path.endsWith('.tsx'));
  expect(reactFiles).toEqual([
    ['src/Card.tsx', card + '\n'],
    ['src/App.tsx', app + '\n'],
  ]);
  expect(first.rows()[0]).toMatchObject({ status: 'accepted', error: undefined, missingImport: undefined });
});
