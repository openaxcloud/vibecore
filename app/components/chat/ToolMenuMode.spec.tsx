/** @vitest-environment jsdom */
import { cleanup, fireEvent, render } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { MobileToolMenuMode, TOOL_MENU_KEY, useToolMenuMode } from './ToolMenuMode';
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.removeItem(TOOL_MENU_KEY);
});

function Sheet({ fallback }: { fallback?: string }) {
  const ref = useRef<HTMLElement>(null);
  const mode = useToolMenuMode(fallback);

  return (
    <>
      <section ref={ref} role="dialog" aria-label="Tools" />
      <MobileToolMenuMode {...mode} dialog={ref} label={mode.grouped ? 'All tools' : 'By category'} />
    </>
  );
}
it('defaults to groups without a query and remembers the reversible choice inside the dialog', () => {
  const first = render(<Sheet />);
  const button = first.getByRole('button', { name: 'All tools' });
  expect(first.getByRole('dialog').contains(button)).toBe(true);
  button.focus();
  fireEvent.click(button);
  expect(document.activeElement).toBe(first.getByRole('button', { name: 'By category' }));
  first.unmount();

  const again = render(<Sheet />);
  fireEvent.click(again.getByRole('button', { name: 'By category' }));
  expect(localStorage.getItem(TOOL_MENU_KEY)).toBe('grouped');
});
it('offers a configured flat default and ignores unknown settings', () => {
  localStorage.setItem(TOOL_MENU_KEY, 'unknown');

  const view = render(<Sheet fallback="all" />);
  fireEvent.click(view.getByRole('button', { name: 'By category' }));
  expect(view.getByRole('button', { name: 'All tools' })).toBeTruthy();
});
it('retains in-memory changes when browser storage refuses reads and writes', () => {
  for (const method of ['getItem', 'setItem'] as const) {
    vi.spyOn(Storage.prototype, method).mockImplementation(() => {
      throw new Error('unavailable');
    });
  }

  const view = render(<Sheet />);
  fireEvent.click(view.getByRole('button', { name: 'All tools' }));
  expect(view.getByRole('button', { name: 'By category' })).toBeTruthy();
});
