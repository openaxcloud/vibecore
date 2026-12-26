import { toast } from 'react-toastify';
import { expect, it, vi } from 'vitest';
import { saveProjectEditor, saveWorkbenchEditor } from './editor-save-feedback';
import { workbenchSurfaceEn as copy } from '~/lib/i18n/catalogs/workbench-surface';

vi.mock('react-toastify', () => ({ toast: { success: vi.fn(), info: vi.fn(), error: vi.fn() } }));

function fixture() {
  vi.clearAllMocks();

  let project = 'A';
  let reject!: (error: Error) => void;
  let resolve!: (value: { filePath: string; persistence: undefined }) => void;

  const pending = new Promise<Parameters<typeof resolve>[0]>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  const store = {
    captureRuntimeScope: () => {
      const original = project;
      return () => original === project;
    },
    saveCurrentDocument: vi.fn(() => pending),
    refreshAllPreviews: vi.fn(),
  };

  return {
    store,
    resolve,
    reject,
    switchProject: () => {
      project = 'B';
    },
  };
}

it.each(['project', 'workbench'] as const)('%s reports failures only in the originating project', async (editor) => {
  for (const switchDuringWrite of [false, true]) {
    const f = fixture();

    const pending =
      editor === 'project'
        ? saveProjectEditor(f.store, () => toast.error('fixture'))
        : saveWorkbenchEditor(f.store, copy);

    if (switchDuringWrite) {
      f.switchProject();
    }

    f.reject(new Error('fixture'));
    await pending;
    expect(toast.error).toHaveBeenCalledTimes(switchDuringWrite ? 0 : 1);
    expect(f.store.saveCurrentDocument).toHaveBeenCalledTimes(1);
    expect(f.store.saveCurrentDocument).toHaveBeenCalledWith('explicit-save');
    expect(f.store.refreshAllPreviews).not.toHaveBeenCalled();
  }
});

it.each([false, true])('checks the scope on an acknowledged legacy write (switch %s)', async (switchDuringWrite) => {
  const f = fixture();
  const pending = saveWorkbenchEditor(f.store, copy);

  if (switchDuringWrite) {
    f.switchProject();
  }

  f.resolve({ filePath: 'file.txt', persistence: undefined });
  await pending;
  expect(f.store.refreshAllPreviews).toHaveBeenCalledTimes(switchDuringWrite ? 0 : 1);
  expect(toast.info).toHaveBeenCalledTimes(switchDuringWrite ? 0 : 1);
  expect(toast.success).not.toHaveBeenCalled();
  expect(toast.error).not.toHaveBeenCalled();
  expect(f.store.saveCurrentDocument).toHaveBeenCalledTimes(1);
  expect(f.store.saveCurrentDocument).toHaveBeenCalledWith('explicit-save');
});
