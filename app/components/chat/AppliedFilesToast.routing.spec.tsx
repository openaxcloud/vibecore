/** @vitest-environment jsdom */
import { afterEach, expect, it, vi } from 'vitest';
import { appliedFilesReceipt, showCoalescedAppliedToast } from './AppliedFilesToast';

afterEach(() => appliedFilesReceipt.set(undefined));

it('updates the current receipt without a body portal and invalidates old actions', () => {
  const undo = vi.fn();
  const clear = showCoalescedAppliedToast(['a'], { onUndoAll: undo });
  const old = appliedFilesReceipt.get()!;
  showCoalescedAppliedToast(['a', 'b'], { onUndoAll: undo });
  old.onUndoAll();
  old.onDismissAll();
  clear();
  expect(undo).not.toHaveBeenCalled();
  expect(appliedFilesReceipt.get()?.files).toEqual(['a', 'b']);
  expect(document.body.childElementCount).toBe(0);
});

it('does not undo a receipt after switching projects', () => {
  const undo = vi.fn();
  showCoalescedAppliedToast(['a'], { onUndoAll: undo, isCurrent: () => false });
  appliedFilesReceipt.get()!.onUndoAll();
  expect(undo).not.toHaveBeenCalled();
});
