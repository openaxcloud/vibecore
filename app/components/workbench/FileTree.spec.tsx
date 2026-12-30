/**
 * @vitest-environment jsdom
 */

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { RuntimeError } from '@vibecore/runtime-contract';
import { atom } from 'nanostores';
import type { ReactNode } from 'react';
import { I18nextProvider } from 'react-i18next';
import { toast } from 'react-toastify';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FileTree } from './FileTree';
import { resolveEmptyExplorerState } from './file-tree-empty-state';
import { useKeybindings } from '~/lib/hooks/useKeybindings';
import { createI18nInstance } from '~/lib/i18n/runtime';
import { createProjectEditorWindow, findPane, openTabInPane } from '~/lib/project-editor-layout';
import type { FileMap } from '~/lib/stores/files';
import { workbenchStore } from '~/lib/stores/workbench';

const { loadRuntimeFiles } = vi.hoisted(() => ({ loadRuntimeFiles: vi.fn(() => Promise.resolve()) }));

function renderInEnglish(node: ReactNode) {
  return render(<I18nextProvider i18n={createI18nInstance('en')}>{node}</I18nextProvider>);
}

vi.mock('~/lib/runtime/RuntimeAdapterProvider', () => ({
  useRuntimeAdapter: () => ({
    workdir: '/home/project',
    readFile: vi.fn(() => Promise.resolve({ content: '', encoding: 'utf8' as const })),
  }),
}));

vi.mock('~/lib/stores/workbench', () => ({
  workbenchStore: {
    createFile: vi.fn(),
    createFolder: vi.fn(),
    deleteFile: vi.fn(),
    deleteFolder: vi.fn(),
    files: { get: () => files },
    isFileLocked: () => ({ locked: false }),
    isFolderLocked: () => ({ isLocked: false }),
    lockFile: vi.fn(),
    lockFolder: vi.fn(),
    loadRuntimeFiles,
    setCurrentDocumentScrollPosition: vi.fn(),
    setSelectedFile: vi.fn(),
    unlockFile: vi.fn(),
    unlockFolder: vi.fn(),
    workspaceLoading: atom(false),
    workspaceStatus: atom<{ status: string } | undefined>(undefined),
    workspaceError: atom<string | undefined>(undefined),
  },
}));

const files = {
  '/home/project/package.json': { type: 'file', content: '{}', isBinary: false },
  '/home/project/src/App.tsx': {
    type: 'file',
    content: 'export default function App() { return null; }',
    isBinary: false,
  },
  '/home/project/node_modules/@babel/core/package.json': { type: 'file', content: '{}', isBinary: false },
  '/home/project/.vite/deps/react.js': { type: 'file', content: 'export {};', isBinary: false },
} satisfies FileMap;

describe('<FileTree /> hidden/system files', () => {
  afterEach(() => {
    cleanup();
  });

  it('hides node_modules and generated folders by default', () => {
    renderInEnglish(<FileTree files={files} rootFolder="/home/project" hideRoot />);

    expect(screen.getByText('package.json')).toBeTruthy();
    expect(screen.getByText('src')).toBeTruthy();
    expect(screen.queryByText('node_modules')).toBeNull();
    expect(screen.queryByText('.vite')).toBeNull();
  });

  it('can reveal hidden/system folders on demand', () => {
    renderInEnglish(<FileTree files={files} rootFolder="/home/project" hideRoot showHiddenFiles />);

    expect(screen.getByText('node_modules')).toBeTruthy();
    expect(screen.getByText('.vite')).toBeTruthy();
  });
});

describe('resolveEmptyExplorerState', () => {
  it('reports loading while the workspace is provisioning', () => {
    const view = resolveEmptyExplorerState({
      filesEmpty: true,
      workspaceLoading: true,
      workspaceStatus: 'starting',
      hasWorkspace: true,
    });

    expect(view.variant).toBe('loading');
    expect(view.showReconnect).toBe(false);
  });

  it('reports an error with a reconnect affordance when the runtime crashed', () => {
    const view = resolveEmptyExplorerState({
      filesEmpty: true,
      workspaceLoading: false,
      workspaceStatus: 'error',
      hasWorkspace: true,
    });

    expect(view.variant).toBe('error');
    expect(view.showReconnect).toBe(true);
  });

  it('treats a stopped/GC-ed workspace as an error, not "still loading"', () => {
    const view = resolveEmptyExplorerState({
      filesEmpty: true,
      workspaceLoading: false,
      workspaceStatus: 'stopped',
      hasWorkspace: true,
    });

    expect(view.variant).toBe('error');
    expect(view.showReconnect).toBe(true);
  });

  it('prefers an explicit error message over a stale loading flag', () => {
    const view = resolveEmptyExplorerState({
      filesEmpty: true,
      workspaceLoading: true,
      workspaceStatus: 'starting',
      workspaceError: 'Crashed runtime',
      hasWorkspace: true,
    });

    expect(view.variant).toBe('error');
    expect(view.description).toBe('Crashed runtime');
  });

  it('keeps the original "No files" copy when the workspace is genuinely ready and empty', () => {
    const view = resolveEmptyExplorerState({
      filesEmpty: true,
      workspaceLoading: false,
      workspaceStatus: 'running',
      hasWorkspace: true,
    });

    expect(view.variant).toBe('empty');
    expect(view.title).toBe('No files available');
  });

  it('shows plain empty state when there is no remote workspace at all', () => {
    const view = resolveEmptyExplorerState({
      filesEmpty: true,
      workspaceLoading: false,
      hasWorkspace: false,
    });

    expect(view.variant).toBe('empty');
  });
});

describe('<FileTree /> empty state', () => {
  afterEach(() => {
    cleanup();
    loadRuntimeFiles.mockClear();
  });

  it('renders an error + Reconnect button for a crashed workspace instead of "loading"', () => {
    renderInEnglish(
      <FileTree
        files={{}}
        rootFolder="/home/project"
        hideRoot
        workspaceStatus="error"
        workspaceLoading={false}
        workspaceError="Crashed runtime"
      />,
    );

    expect(screen.getByText('Crashed runtime')).toBeTruthy();
    expect(screen.queryByText('Project files will appear here once the workspace is loaded.')).toBeNull();

    fireEvent.click(screen.getByText('Reconnect'));

    // BUG-IDE-007 — un geste de l'utilisateur demande la RÉPARATION, pas une simple relecture.
    expect(loadRuntimeFiles).toHaveBeenCalledWith('.', { reparer: true });
  });

  it('shows a loading state while the workspace provisions', () => {
    renderInEnglish(
      <FileTree files={{}} rootFolder="/home/project" hideRoot workspaceStatus="starting" workspaceLoading={true} />,
    );

    expect(screen.getByText('Loading workspace files…')).toBeTruthy();
    expect(screen.queryByText('Reconnect')).toBeNull();
  });
});

describe('<FileTree /> French copy', () => {
  afterEach(() => {
    cleanup();
  });

  it('renders localized loading and recovery copy without leaking a raw English runtime error', () => {
    render(
      <I18nextProvider i18n={createI18nInstance('fr')}>
        <FileTree
          files={{}}
          rootFolder="/home/project"
          hideRoot
          workspaceStatus="error"
          workspaceLoading={false}
          workspaceError="Crashed runtime"
        />
      </I18nextProvider>,
    );

    expect(screen.getByText('Espace de travail indisponible')).toBeTruthy();
    expect(screen.getByText('Reconnecter')).toBeTruthy();
    expect(screen.queryByText('Crashed runtime')).toBeNull();
    expect(screen.queryByText('Workspace unavailable')).toBeNull();
  });
});

describe('inline file-name keyboard ownership', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it.each([{ isComposing: true }, { keyCode: 229 }])(
    'does not create a file when Enter confirms an IME composition (%j)',
    async (composition) => {
      const { workbenchStore } = await import('~/lib/stores/workbench');
      renderInEnglish(<FileTree files={files} rootFolder="/home/project" hideRoot />);
      fireEvent.contextMenu(screen.getByText('src'));
      fireEvent.click(screen.getByRole('menuitem', { name: 'New File' }));

      const input = screen.getByPlaceholderText('Enter file name…');
      fireEvent.change(input, { target: { value: '日本語.ts' } });
      fireEvent.keyDown(input, { key: 'Enter', ...composition });
      expect(workbenchStore.createFile).not.toHaveBeenCalled();
    },
  );
});

describe('inline file-name submission and cancellation', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('submits exactly once after composition and owns the Enter event', async () => {
    const { workbenchStore } = await import('~/lib/stores/workbench');
    vi.mocked(workbenchStore.createFile).mockResolvedValue(true);

    const parentKey = vi.fn();
    renderInEnglish(
      <div onKeyDown={parentKey}>
        <FileTree files={files} rootFolder="/home/project" hideRoot />
      </div>,
    );
    fireEvent.contextMenu(screen.getByText('src'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'New File' }));

    const input = screen.getByRole('textbox', { name: 'Enter file name…' });
    fireEvent.change(input, { target: { value: '日本語.ts' } });
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    expect(workbenchStore.createFile).not.toHaveBeenCalled();
    parentKey.mockClear();
    fireEvent.keyDown(input, { key: 'Enter', isComposing: false });
    expect(workbenchStore.createFile).toHaveBeenCalledExactlyOnceWith('/home/project/src/日本語.ts', '');
    expect(parentKey).not.toHaveBeenCalled();
  });

  it('cancels locally on Escape without submitting or closing a parent layer', async () => {
    const { workbenchStore } = await import('~/lib/stores/workbench');
    const parentKey = vi.fn();
    renderInEnglish(
      <div onKeyDown={parentKey}>
        <FileTree files={files} rootFolder="/home/project" hideRoot />
      </div>,
    );
    fireEvent.contextMenu(screen.getByText('src'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'New File' }));

    const input = screen.getByRole('textbox', { name: 'Enter file name…' });
    fireEvent.change(input, { target: { value: 'cancelled.ts' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('textbox', { name: 'Enter file name…' })).toBeNull();
    expect(workbenchStore.createFile).not.toHaveBeenCalled();
    expect(parentKey).not.toHaveBeenCalled();
  });
});

describe('file context menu with global IDE shortcuts', () => {
  afterEach(cleanup);

  it('closes on Escape and restores the file opener without closing the IDE overlay', async () => {
    const runAction = vi.fn();

    function Harness() {
      useKeybindings({
        bindings: [{ combo: 'escape', action: 'overlay.close', label: '', description: '', category: 'Help' }],
        getContext: () => ({}),
        runAction,
      });
      return <FileTree files={files} rootFolder="/home/project" hideRoot />;
    }
    renderInEnglish(<Harness />);

    const opener = screen.getByRole('button', { name: 'package.json' });
    opener.focus();
    fireEvent.contextMenu(opener);

    expect(screen.getByRole('menu').style.maxWidth).toBe('var(--radix-context-menu-content-available-width)');

    const action = screen.getByRole('menuitem', { name: 'Rename' });
    action.focus();
    fireEvent.keyDown(action, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(runAction).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(opener));
    fireEvent.keyDown(opener, { key: 'Escape' });
    expect(runAction).toHaveBeenCalledOnce();
  });
});

it.each([
  ['en', 'Reconnect', 'Reconnect to load your project files.'],
  ['fr', 'Reconnecter', 'Reconnectez-vous pour charger les fichiers du projet.'],
] as const)('explains how to recover from startup failure despite stale loading (%s)', (language, button, guidance) => {
  const view = render(
    <I18nextProvider i18n={createI18nInstance(language)}>
      <FileTree files={{}} hideRoot workspaceStatus="error" workspaceLoading workspaceError="CrashLoopBackOff" />
    </I18nextProvider>,
  );

  try {
    const instructions = view.getByText((text) => text.includes(guidance));
    const details = view.container.querySelector('details');

    if (language === 'en') {
      expect(details?.open).toBe(false);
      expect(view.getByText('CrashLoopBackOff').closest('details')).toBe(details);
      expect(instructions.compareDocumentPosition(details!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    } else {
      expect(details).toBeNull();
      expect(view.queryByText('CrashLoopBackOff')).toBeNull();
    }

    expect(view.getByRole('button', { name: button })).toBeTruthy();
    expect(loadRuntimeFiles).not.toHaveBeenCalled();
  } finally {
    view.unmount();
  }
});

describe('unconfirmed explorer change', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });
  describe.each(['delete', 'rename'] as const)('%s', (operation) => {
    it.each([
      [
        'en',
        'Delete',
        'The workspace changed, but saving is unconfirmed. Check the files before making another change.',
      ],
      [
        'fr',
        'Supprimer',
        'L’espace de travail a été modifié, mais la sauvegarde reste à confirmer. Vérifiez les fichiers avant toute autre modification.',
      ],
    ] as const)('explains the applied step once in %s', async (language, label, message) => {
      const notify = vi.spyOn(toast, 'error').mockReturnValue('notice');
      const remove = vi.mocked(workbenchStore.deleteFolder);

      // The destination must be confirmed before the source delete is attempted.
      if (operation === 'rename') {
        vi.mocked(workbenchStore.createFile).mockResolvedValueOnce(true);
      }

      remove.mockClear().mockRejectedValueOnce(
        new RuntimeError('fixture', {
          code: 'PROJECT_FILE_PERSISTENCE_FAILED',
          status: 409,
          details: JSON.stringify({ persistence: { runtime: 'applied', manifest: 'unconfirmed' }, retryable: false }),
        }),
      );
      render(
        <I18nextProvider i18n={createI18nInstance(language)}>
          <FileTree files={files} rootFolder="/home/project" hideRoot />
        </I18nextProvider>,
      );
      fireEvent.contextMenu(screen.getByText('src'));

      if (operation === 'delete') {
        fireEvent.click(screen.getByRole('menuitem', { name: new RegExp(label) }));
        fireEvent.click(await screen.findByRole('button', { name: label }));
      } else {
        fireEvent.click(screen.getByRole('menuitem', { name: language === 'en' ? 'Rename' : 'Renommer' }));

        const input = await screen.findByRole('textbox');
        fireEvent.change(input, { target: { value: 'renamed-src' } });
        fireEvent.keyDown(input, { key: 'Enter' });
      }

      await waitFor(() => expect(notify).toHaveBeenCalledWith(message));
      expect(remove).toHaveBeenCalledTimes(1);
    });
  });
});

describe('Confirmed rename of an open file', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it.each(['success', 'refused', 'unconfirmed'])(
    'reports the new path only after both operations succeed (%s)',
    async (result) => {
      const renamed = vi.fn();
      const error = vi.spyOn(toast, 'error').mockReturnValue('notice');
      const remove = vi.mocked(workbenchStore.deleteFile).mockClear();
      vi.mocked(workbenchStore.createFile).mockResolvedValueOnce(result !== 'refused');

      if (result === 'success') {
        remove.mockResolvedValueOnce(true);
      } else if (result === 'unconfirmed') {
        remove.mockRejectedValueOnce(new Error('unconfirmed'));
      }

      const preview = vi.fn();
      renderInEnglish(
        <FileTree
          files={files}
          rootFolder="/home/project"
          hideRoot
          selectedFile="/home/project/package.json"
          onFilePreview={preview}
          onPathRenamed={renamed}
        />,
      );
      fireEvent.contextMenu(screen.getByText('package.json'));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));

      const input = await screen.findByRole('textbox');
      fireEvent.change(input, { target: { value: 'saved.json' } });
      fireEvent.keyDown(input, { key: 'Enter' });

      if (result === 'success') {
        await waitFor(() =>
          expect(renamed).toHaveBeenCalledExactlyOnceWith('/home/project/package.json', '/home/project/saved.json'),
        );
      } else {
        await waitFor(() => expect(error).toHaveBeenCalled());
        expect(renamed).not.toHaveBeenCalled();
      }

      expect(preview).not.toHaveBeenCalled();
      expect(workbenchStore.createFile).toHaveBeenCalledExactlyOnceWith('/home/project/saved.json', '{}');
      expect(remove).toHaveBeenCalledTimes(result === 'refused' ? 0 : 1);
    },
  );

  async function submit(name: string, preview = vi.fn()) {
    renderInEnglish(
      <FileTree
        files={files}
        rootFolder="/home/project"
        hideRoot
        selectedFile="/home/project/package.json"
        onFilePreview={preview}
      />,
    );
    fireEvent.contextMenu(screen.getByText('package.json'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));

    const input = await screen.findByRole('textbox');
    fireEvent.change(input, { target: { value: name } });
    fireEvent.keyDown(input, { key: 'Enter' });

    return preview;
  }

  it.each(['  ', '.', '..', 'src/test.json', 'src\\test.json'])('rejects %j before writing', async (name) => {
    const notify = vi.spyOn(toast, 'error').mockReturnValue('notice');
    const preview = await submit(name);

    expect(notify).toHaveBeenCalledWith(expect.stringContaining('Enter a name'));
    expect(workbenchStore.createFile).not.toHaveBeenCalled();
    expect(workbenchStore.deleteFile).not.toHaveBeenCalled();
    expect(preview).not.toHaveBeenCalled();
  });

  it('opens the renamed file in the active editor', async () => {
    vi.mocked(workbenchStore.createFile).mockResolvedValueOnce(true);
    vi.mocked(workbenchStore.deleteFile).mockResolvedValueOnce(true);

    let layout = createProjectEditorWindow();

    const open = (filePath: string) => {
      layout = openTabInPane(layout, {
        paneId: layout.activePaneId,
        tab: { id: filePath, panel: 'editor', filePath, preview: true },
      });
    };
    const activePath = () => {
      const pane = findPane(layout, layout.activePaneId);
      return pane?.tabs.find((tab) => tab.id === pane.activeTabId)?.filePath;
    };

    open('/home/project/package.json');
    expect(activePath()).toBe('/home/project/package.json');
    await submit('next.json', vi.fn(open));

    await waitFor(() => expect(activePath()).toBe('/home/project/next.json'));
    expect(workbenchStore.createFile).toHaveBeenCalledWith('/home/project/next.json', '{}');
  });
});
