import { toast } from 'react-toastify';
import { fileSaveNotice, type WorkbenchSurfaceCopy } from '~/lib/i18n/catalogs/workbench-surface';
import type { WorkbenchStore } from '~/lib/stores/workbench';

type EditorStore = Pick<WorkbenchStore, 'captureRuntimeScope' | 'saveCurrentDocument'>;

export async function saveProjectEditor(store: EditorStore, onError: (error: unknown) => void) {
  const scopeIsCurrent = store.captureRuntimeScope();

  try {
    await store.saveCurrentDocument('explicit-save');
  } catch (error) {
    if (scopeIsCurrent()) {
      onError(error);
    }
  }
}

export async function saveWorkbenchEditor(
  store: EditorStore & Pick<WorkbenchStore, 'refreshAllPreviews'>,
  copy: WorkbenchSurfaceCopy,
) {
  const scopeIsCurrent = store.captureRuntimeScope();

  try {
    const receipt = await store.saveCurrentDocument('explicit-save');

    if (!scopeIsCurrent() || !receipt) {
      return;
    }

    store.refreshAllPreviews();

    const notify = receipt.persistence ? toast.success : toast.info;
    notify(fileSaveNotice(copy, receipt), { toastId: 'file-saved' });
  } catch {
    if (scopeIsCurrent()) {
      toast.error(copy['workbenchSurface.files.saveFailed']);
    }
  }
}
