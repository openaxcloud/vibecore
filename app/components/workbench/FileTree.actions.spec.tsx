/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { RuntimeError } from '@vibecore/runtime-contract';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FileTree } from './FileTree';
import type { FileMap } from '~/lib/stores/files';

const fixture = vi.hoisted(() => ({
  scope: 'A',
  language: 'en',
  logError: vi.fn(),
  files: {} as FileMap,
  read: vi.fn<() => Promise<{ content: string; encoding?: 'utf8' | 'base64' }>>(),
  createFile: vi.fn(async () => true),
  createFolder: vi.fn(async () => true),
  deleteFile: vi.fn(async () => true),
  deleteFolder: vi.fn(async () => true),
  renamed: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}));

vi.mock('~/utils/fileLocks', () => ({ getCurrentChatId: () => fixture.scope }));
vi.mock('~/lib/persistence/lockedFiles', () => ({
  isFileLocked: () => ({ locked: false }),
  isFolderLocked: () => ({ locked: false }),
}));
vi.mock('~/lib/runtime/RuntimeAdapterProvider', () => ({
  useRuntimeAdapter: () => ({ workdir: '/home/project', readFile: fixture.read }),
}));
vi.mock('~/lib/stores/workbench', async () => {
  const { atom } = await import('nanostores');

  return {
    workbenchStore: {
      ...fixture,
      captureRuntimeScope: () => {
        const scope = fixture.scope;

        return () => scope === fixture.scope;
      },
      files: { get: () => fixture.files },
      workspaceLoading: atom(false),
      workspaceError: atom(undefined),
      workspaceStatus: atom(undefined),
      isFileLocked: () => ({ locked: false }),
      isFolderLocked: () => ({ isLocked: false }),
    },
  };
});
vi.mock('react-toastify', () => ({ toast: { success: fixture.success, error: fixture.error } }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: { language: fixture.language } }) }));
vi.mock('~/utils/logger', async (importOriginal) => {
  const original = await importOriginal<typeof import('~/utils/logger')>();

  return {
    ...original,
    createScopedLogger: (scope: string) => ({ ...original.createScopedLogger(scope), error: fixture.logError }),
  };
});
vi.mock('~/components/ui/Dialog', () => ({ ConfirmationDialog: () => null }));
vi.mock('~/components/git/GitStatusBadge', () => ({ GitStatusBadge: () => null }));

const source = '/home/project/src/item.txt';
const file = { type: 'file', content: '', isBinary: false } as const;

function selectAction(action: string, row = 'item.txt') {
  const view = render(
    <FileTree files={fixture.files} rootFolder="/home/project" hideRoot onPathRenamed={fixture.renamed} />,
  );
  fireEvent.contextMenu(screen.getByText(row));
  fireEvent.click(screen.getByRole('menuitem', { name: action }));

  if (action === 'Rename' || action === 'Renommer') {
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'next' } });
    fireEvent.keyDown(input, { key: 'Enter' });
  }

  return view;
}

beforeEach(() => {
  fixture.language = 'en';
  fixture.scope = 'A';
  fixture.files = { [source]: file };
  fixture.read.mockResolvedValue({ content: 'A' });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it.each([
  ['en', 'Duplicate', 'Copy refused', 'Failed to duplicate file'],
  ['fr', 'Dupliquer', 'Copie refusée', 'Impossible de dupliquer le fichier'],
  ['en', 'Rename', 'Rename refused', 'Failed to rename file'],
  ['fr', 'Renommer', 'Renommage refusé', 'Impossible de renommer le fichier'],
])('localizes a refused %s %s operation', async (language, action, reason, message) => {
  fixture.language = language;

  const rename = action === 'Rename' || action === 'Renommer';

  (rename ? fixture.deleteFile : fixture.createFile).mockResolvedValueOnce(false);
  selectAction(action);
  await waitFor(() => expect(fixture.error).toHaveBeenCalledWith(message));
  expect(fixture.logError).toHaveBeenCalledWith(new Error(reason));
  expect(fixture.deleteFile).toHaveBeenCalledTimes(rename ? 1 : 0);
  expect(fixture.renamed).not.toHaveBeenCalled();
  expect(fixture.success).not.toHaveBeenCalled();
});

describe.each(['Rename', 'Duplicate'])('%s', (action) => {
  it('abandons a late read after switching projects', async () => {
    selectAction(action);
    await act(async () => {
      fixture.scope = 'B';
      fixture.files = { [source]: { ...file, content: 'B' } };
    });
    expect(fixture.read).toHaveBeenCalledOnce();
    expect(fixture.createFile).not.toHaveBeenCalled();
    expect(fixture.deleteFile).not.toHaveBeenCalled();
    expect(fixture.renamed).not.toHaveBeenCalled();
    expect(fixture.success).not.toHaveBeenCalled();
    expect(fixture.error).not.toHaveBeenCalled();
  });

  it('does not resume an earlier read when the original project reopens', async () => {
    const view = selectAction(action);

    for (const scope of ['B', 'A']) {
      fixture.scope = scope;
      fixture.files = { [source]: { ...file, content: scope } };
      view.rerender(
        <FileTree files={fixture.files} rootFolder="/home/project" hideRoot onPathRenamed={fixture.renamed} />,
      );
    }

    await act(async () => Promise.resolve());
    expect(fixture.read).toHaveBeenCalledOnce();
    expect(fixture.createFile).not.toHaveBeenCalled();
    expect(fixture.deleteFile).not.toHaveBeenCalled();
    expect(fixture.success).not.toHaveBeenCalled();
  });

  it('refuses a destination occupied during the read', async () => {
    const dest = action === 'Rename' ? 'next' : 'item copy.txt';
    selectAction(action);
    await act(async () => {
      fixture.files = { ...fixture.files, ['/home/project/src/' + dest]: file };
    });
    expect(fixture.createFile).not.toHaveBeenCalled();
    expect(fixture.deleteFile).not.toHaveBeenCalled();
    expect(fixture.error).toHaveBeenCalledWith(expect.stringContaining('already exists'));
  });

  it('reports a refused write without success', async () => {
    fixture.createFile.mockResolvedValueOnce(false);
    selectAction(action);
    await waitFor(() => expect(fixture.error).toHaveBeenCalledOnce());
    expect(fixture.success).not.toHaveBeenCalled();
    expect(fixture.deleteFile).not.toHaveBeenCalled();
  });

  it('stops a folder operation at a refused child', async () => {
    fixture.files['/home/project/src'] = { type: 'folder' };
    fixture.createFile.mockResolvedValueOnce(false);
    selectAction(action, 'src');
    await waitFor(() => expect(fixture.error).toHaveBeenCalledOnce());
    expect(fixture.createFolder).toHaveBeenCalledOnce();
    expect(fixture.deleteFolder).not.toHaveBeenCalled();
    expect(fixture.success).not.toHaveBeenCalled();
  });
});

it('does not remove the source after switching projects during creation', async () => {
  fixture.createFile.mockImplementationOnce(async () => {
    fixture.scope = 'B';
    return true;
  });
  selectAction('Rename');
  await act(async () => Promise.resolve());
  expect(fixture.createFile).toHaveBeenCalledOnce();
  expect(fixture.deleteFile).not.toHaveBeenCalled();
  expect(fixture.success).not.toHaveBeenCalled();
});

it('copies a path relative to the root', () => {
  const writeText = vi.fn(async () => undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  selectAction('Copy relative path');
  expect(writeText).toHaveBeenCalledExactlyOnceWith('src/item.txt');
});

it.each(['Copy path', 'Copy relative path'])('handles a rejected clipboard promise for %s', async (action) => {
  const denied = Promise.reject(new Error('synthetic refusal'));

  // Observe the same rejection in the red run without leaking it to the test runner.
  void denied.catch(() => undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText: () => denied } });
  selectAction(action);
  await act(async () => Promise.resolve());
  expect(fixture.error).toHaveBeenCalledOnce();
  expect(fixture.success).not.toHaveBeenCalled();
});

function switchProjects(view: ReturnType<typeof selectAction>, mode: 'keep' | 'absent' | 'remount') {
  for (const scope of ['B', 'A']) {
    fixture.scope = scope;
    fixture.files = mode === 'absent' && scope === 'B' ? {} : { [source]: { ...file, content: scope } };
    view.rerender(
      <FileTree
        key={mode === 'remount' ? scope : undefined}
        files={fixture.files}
        rootFolder="/home/project"
        hideRoot
        onPathRenamed={fixture.renamed}
      />,
    );
  }
}

function pending<T>() {
  let resolve!: (value: T) => void;

  const promise = new Promise<T>((done) => {
    resolve = done;
  });

  return { promise, resolve };
}

function expectNoFeedback() {
  expect(fixture.renamed).not.toHaveBeenCalled();
  expect(fixture.success).not.toHaveBeenCalled();
  expect(fixture.error).not.toHaveBeenCalled();
}

describe.each(['keep', 'absent', 'remount'] as const)('A → B → A (%s)', (mode) => {
  it.each([
    ['Rename', true],
    ['Rename', false],
    ['Duplicate', true],
    ['Duplicate', false],
  ] as const)('ignores a pending read for %s (locked on return: %s)', async (action, locked) => {
    const read = pending<{ content: string }>();
    fixture.read.mockReturnValueOnce(read.promise);

    const view = selectAction(action);
    expect(fixture.read).toHaveBeenCalledOnce();
    switchProjects(view, mode);
    fixture.files[source] = { ...file, content: 'new A', isLocked: locked };
    await act(async () => read.resolve({ content: 'stale' }));
    expect(fixture.createFile).not.toHaveBeenCalled();
    expect(fixture.deleteFile).not.toHaveBeenCalled();
    expectNoFeedback();
  });

  it.each(['Rename', 'Duplicate'])('stops after an already issued write for %s', async (action) => {
    const write = pending<boolean>();
    fixture.createFile.mockReturnValueOnce(write.promise);

    const view = selectAction(action);
    await waitFor(() => expect(fixture.createFile).toHaveBeenCalledOnce());
    switchProjects(view, mode);
    await act(async () => write.resolve(true));
    expect(fixture.createFile).toHaveBeenCalledOnce();
    expect(fixture.deleteFile).not.toHaveBeenCalled();
    expectNoFeedback();
  });
});

it.each(['absent', 'remount'] as const)('ignores a pending delete after switching (%s)', async (mode) => {
  const removal = pending<boolean>();
  fixture.deleteFile.mockReturnValueOnce(removal.promise);

  const view = selectAction('Rename');
  await waitFor(() => expect(fixture.deleteFile).toHaveBeenCalledOnce());
  switchProjects(view, mode);
  await act(async () => removal.resolve(true));
  expect(fixture.deleteFile).toHaveBeenCalledOnce();
  expectNoFeedback();
});

it('confirms a successful rename if its own deletion removed the source row in the same project', async () => {
  const removal = pending<boolean>();
  fixture.deleteFile.mockReturnValueOnce(removal.promise);

  const view = selectAction('Rename');
  await waitFor(() => expect(fixture.deleteFile).toHaveBeenCalledOnce());

  const target = '/home/project/src/next';
  fixture.files = { [target]: file };
  view.rerender(<FileTree files={fixture.files} rootFolder="/home/project" hideRoot onPathRenamed={fixture.renamed} />);
  expect(screen.queryByText('item.txt')).toBeNull();
  await act(async () => removal.resolve(true));
  expect(fixture.renamed).toHaveBeenCalledExactlyOnceWith(source, target);
  expect(fixture.success).toHaveBeenCalledOnce();
});

describe('individual file download', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    ['en', 'Download file', 'You do not have permission to download this file.', 'Could not download the saved file.'],
    [
      'fr',
      'Télécharger le fichier',
      'Vous n’avez pas l’autorisation de télécharger ce fichier.',
      'Impossible de télécharger le fichier enregistré.',
    ],
  ])(
    'reports denied and failed reads in %s without downloading cached data',
    async (language, label, denied, failed) => {
      fixture.language = language;
      fixture.files = { [source]: { ...file, content: 'cached' } };

      const click = vi.spyOn(HTMLAnchorElement.prototype, 'click');
      fixture.read.mockRejectedValueOnce(new RuntimeError('private details', { status: 403 }));
      selectAction(label);
      await waitFor(() => expect(fixture.error).toHaveBeenCalledWith(denied));
      cleanup();
      fixture.read.mockRejectedValueOnce(new Error('private details'));
      selectAction(label);
      await waitFor(() => expect(fixture.error).toHaveBeenCalledWith(failed));
      expect(click).not.toHaveBeenCalled();
      expect(fixture.success).not.toHaveBeenCalled();
    },
  );

  it('discards a completed read after switching project', async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click');
    fixture.read.mockResolvedValueOnce({ content: 'c2F2ZWQ=', encoding: 'base64' });
    selectAction('Download file');
    await act(async () => {
      fixture.scope = 'B';
    });
    expect(fixture.read).toHaveBeenCalledWith('src/item.txt', { encoding: 'base64' });
    expect(click).not.toHaveBeenCalled();
    expect(fixture.error).not.toHaveBeenCalled();
  });

  it('discards an earlier download after returning to the original project', async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click');
    fixture.read.mockResolvedValueOnce({ content: '77u/YWJj', encoding: 'base64' });

    const view = selectAction('Download file');

    for (const scope of ['B', 'A']) {
      fixture.scope = scope;
      fixture.files = { [source]: { ...file, content: scope } };
      view.rerender(
        <FileTree files={fixture.files} rootFolder="/home/project" hideRoot onPathRenamed={fixture.renamed} />,
      );
    }

    await act(async () => Promise.resolve());
    expect(fixture.read).toHaveBeenCalledOnce();
    expect(click).not.toHaveBeenCalled();
    expect(fixture.error).not.toHaveBeenCalled();
  });

  it('does not offer single-file download on folders', () => {
    render(<FileTree files={fixture.files} rootFolder="/home/project" hideRoot />);
    fireEvent.contextMenu(screen.getByText('src'));
    expect(screen.getByRole('menuitem', { name: 'Duplicate' })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: 'Download file' })).toBeNull();
  });

  it.each([
    ['UTF-8', Buffer.from('Été\r\n')],
    ['empty', Buffer.alloc(0)],
    ['BOM', Buffer.from('efbbbf616263', 'hex')],
    ['U+FFFD', Buffer.from('efbfbd', 'hex')],
    ['invalid UTF-8', Buffer.from([255])],
    ['NUL', Buffer.from([0])],
  ] as const)('downloads the saved %s bytes with the basename and no writes', async (_, bytes) => {
    const content = bytes.toString('base64');
    const createObjectURL = vi.fn((_blob: Blob) => 'blob:test');
    vi.stubGlobal(
      'URL',
      class extends URL {
        static createObjectURL = createObjectURL;
      },
    );

    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    fixture.read.mockResolvedValueOnce({ content, encoding: 'base64' });
    selectAction('Download file');
    await waitFor(() => expect(click).toHaveBeenCalledOnce());
    expect(fixture.read).toHaveBeenCalledWith('src/item.txt', { encoding: 'base64' });
    expect(click.mock.contexts[0].download).toBe('item.txt');
    expect(document.querySelector('a[download]')).toBeNull();

    const reader = new FileReader();

    const read = new Promise((resolve) => {
      reader.onload = () => resolve(reader.result);
    });
    reader.readAsDataURL(createObjectURL.mock.calls[0][0]);
    expect(await read).toBe('data:application/octet-stream;base64,' + content);
    expect(fixture.createFile).not.toHaveBeenCalled();
    expect(fixture.deleteFile).not.toHaveBeenCalled();
  });

  it.each([
    { content: 'unclassified' },
    { content: 'abc', encoding: 'utf8' },
    { content: '!!!', encoding: 'base64' },
    { content: '\uFFFD', encoding: 'utf8' },
  ] as const)('fails closed for ambiguous or malformed reads %j', async (result) => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click');
    fixture.read.mockResolvedValueOnce(result);
    selectAction('Download file');
    await waitFor(() => expect(fixture.error).toHaveBeenCalledWith('Could not download the saved file.'));
    expect(click).not.toHaveBeenCalled();
  });
});

it.each([
  ['en', 'New File', 'createFile', 'Failed to create file'],
  ['fr', 'Nouveau fichier', 'createFile', 'Impossible de créer le fichier'],
  ['en', 'New Folder', 'createFolder', 'Failed to create folder'],
  ['fr', 'Nouveau dossier', 'createFolder', 'Impossible de créer le dossier'],
] as const)('reports a failed %s %s and allows retry', async (language, action, method, message) => {
  fixture.language = language;
  fixture[method].mockRejectedValueOnce(new Error('offline'));
  selectAction(action);

  const input = screen.getByRole('textbox');
  fireEvent.change(input, { target: { value: 'notes' } });
  fireEvent.keyDown(input, { key: 'Enter' });

  await waitFor(() => expect(fixture.error).toHaveBeenCalledExactlyOnceWith(message));
  expect(fixture.success).not.toHaveBeenCalled();
  expect(screen.getByRole('textbox')).toBe(input);
  fireEvent.keyDown(input, { key: 'Enter' });
  await waitFor(() => expect(fixture.success).toHaveBeenCalledTimes(1));
  expect(fixture[method]).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('textbox')).toBeNull();
});

it('warns without offering an immediate retry when file creation was applied but persistence is uncertain', async () => {
  fixture.createFile.mockRejectedValueOnce(
    new RuntimeError('unconfirmed', {
      code: 'PROJECT_FILE_PERSISTENCE_FAILED',
      status: 409,
      details: JSON.stringify({ retryable: false, persistence: { runtime: 'applied', manifest: 'unconfirmed' } }),
    }),
  );
  selectAction('New File');

  const input = screen.getByRole('textbox');
  fireEvent.change(input, { target: { value: 'notes.txt' } });
  fireEvent.keyDown(input, { key: 'Enter' });

  await waitFor(() =>
    expect(fixture.error).toHaveBeenCalledExactlyOnceWith(
      'The workspace changed, but saving is unconfirmed. Check the files before making another change.',
    ),
  );
  expect(fixture.success).not.toHaveBeenCalled();
  expect(screen.queryByRole('textbox')).toBeNull();
});
