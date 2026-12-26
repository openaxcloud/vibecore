// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { UnsavedDraftNotice } from './UnsavedDraftNotice';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('allows normal autosave and typing to settle, and drops the warning on a clean file', () => {
  vi.useFakeTimers();

  const view = render(<UnsavedDraftNotice value="one" />);
  act(() => vi.advanceTimersByTime(2000));
  view.rerender(<UnsavedDraftNotice value="two" />);
  act(() => vi.advanceTimersByTime(2000));
  expect(screen.queryByRole('status')).toBeNull();
  act(() => vi.advanceTimersByTime(1100));
  expect(screen.getByRole('status').textContent).toContain('Save not confirmed');
  view.unmount();
  expect(screen.queryByRole('status')).toBeNull();
});

it.each([true, false])('copies only on request and reports the clipboard result (%s)', async (success) => {
  vi.useFakeTimers();

  const writeText = vi.fn(async () => {
    if (!success) {
      throw new Error('private test reason');
    }
  });
  vi.stubGlobal('navigator', { clipboard: { writeText } });

  const view = render(<UnsavedDraftNotice value="draft" />);
  act(() => vi.advanceTimersByTime(3000));
  expect(writeText).not.toHaveBeenCalled();
  await act(async () => {
    fireEvent.click(screen.getByRole('button'));
  });
  expect(writeText).toHaveBeenCalledWith('draft');
  expect(screen.getByRole('status').textContent).toContain(success ? 'Draft copied' : 'Copy the text manually');
  expect(document.body.textContent).not.toMatch(/private test reason|saved successfully/i);
  view.rerender(<UnsavedDraftNotice value="new text" />);
  expect(screen.getByRole('status').textContent).toContain('Save not confirmed');
});
