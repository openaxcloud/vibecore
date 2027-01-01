/** @vitest-environment jsdom */
import { cleanup, fireEvent, render } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { PinnedTerminalSeparator } from './PinnedTerminalSeparator';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function fixture(label = 'Resize pinned terminal') {
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(620);

  const commit = vi.fn();

  function Drawer() {
    const [height, setHeight] = useState(720);

    return (
      <main>
        <div>
          <PinnedTerminalSeparator
            label={label}
            height={height}
            onResize={(next) => {
              commit(next);
              setHeight(next);
            }}
          />
        </div>
      </main>
    );
  }

  const handle = render(<Drawer />).getByRole('separator', { name: label });
  const shell = handle.parentElement!;
  shell.getBoundingClientRect = () => new DOMRect(0, 372, 800, 248);
  handle.setPointerCapture = vi.fn();

  function pointer(type: string, clientY: number, pointerId = 3) {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientY });
    fireEvent(handle, Object.assign(event, { pointerType: 'touch', isPrimary: true, pointerId }));
  }

  return { handle, shell, commit, pointer };
}

it.each(['Resize pinned terminal', 'Redimensionner le terminal épinglé'])(
  'supports focus and bounded keys for %s',
  (label) => {
    const { handle, commit } = fixture(label);
    expect(handle.tabIndex).toBe(0);
    handle.focus();
    expect(handle.getAttribute('aria-orientation')).toBe('horizontal');
    expect(handle.getAttribute('aria-valuemin')).toBe('120');
    expect(handle.getAttribute('aria-valuemax')).toBe('248');
    expect(handle.getAttribute('aria-valuenow')).toBe('248');

    for (const [key, value] of [
      ['ArrowDown', 238],
      ['ArrowUp', 248],
      ['Home', 120],
      ['ArrowDown', 120],
      ['End', 248],
    ] as const) {
      expect(fireEvent.keyDown(handle, { key })).toBe(false);
      expect(handle.getAttribute('aria-valuenow')).toBe(String(value));
      expect(document.activeElement).toBe(handle);
    }

    expect(fireEvent.keyDown(handle, { key: 'Tab' })).toBe(true);
    expect(commit).toHaveBeenCalledTimes(5);
  },
);

it('captures one touch and commits only on release, starting from the visible height', () => {
  const { handle, shell, pointer, commit } = fixture();
  pointer('pointerdown', 372);
  expect(handle.setPointerCapture).toHaveBeenCalledWith(3);
  pointer('pointermove', 412);
  pointer('pointermove', 500, 4);
  pointer('pointerup', 500, 4);
  expect(shell.style.getPropertyValue('--project-terminal-height')).toBe('208px');
  expect(handle.getAttribute('aria-valuenow')).toBe('208');
  expect(commit).not.toHaveBeenCalled();
  pointer('pointerup', 412);
  pointer('lostpointercapture', 412);
  expect(commit.mock.calls).toEqual([[208]]);
});

it.each(['pointercancel', 'lostpointercapture'])('restores the requested height on %s', (event) => {
  const { handle, shell, pointer, commit } = fixture();
  pointer('pointerdown', 372);
  pointer('pointermove', 610);
  expect(handle.getAttribute('aria-valuenow')).toBe('120');
  pointer(event, 610);
  pointer('pointerup', 610);
  expect(shell.style.getPropertyValue('--project-terminal-height')).toBe('720px');
  expect(handle.getAttribute('aria-valuenow')).toBe('248');
  expect(commit).not.toHaveBeenCalled();
});
