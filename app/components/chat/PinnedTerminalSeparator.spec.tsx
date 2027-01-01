/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { PinnedTerminalSeparator } from './PinnedTerminalSeparator';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function fixture(label = 'Resize pinned terminal', initial = 720) {
  let measure: () => void;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        measure = callback;
      }

      observe = vi.fn();
      disconnect = vi.fn();
    },
  );

  const hostHeight = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(620);

  const commit = vi.fn();

  function Drawer() {
    const [height, setHeight] = useState(initial);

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
  shell.getBoundingClientRect = () => new DOMRect(0, 372, 800, Math.min(initial, 248));
  handle.setPointerCapture = vi.fn();

  function pointer(type: string, clientY: number, pointerId = 3) {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientY });
    fireEvent(handle, Object.assign(event, { pointerType: 'touch', isPrimary: true, pointerId }));
  }

  function resize(height: number, notify = true) {
    hostHeight.mockReturnValue(height);

    if (notify) {
      act(() => measure());
    }
  }

  return { handle, shell, commit, pointer, resize };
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

it.each([true, false])('rechecks the host on release (observer already fired: %s)', (notify) => {
  const { handle, shell, pointer, commit, resize } = fixture(undefined, 120);
  pointer('pointerdown', 500);
  pointer('pointermove', 390);
  expect(handle.getAttribute('aria-valuenow')).toBe('230');
  resize(400, notify);

  if (notify) {
    expect(handle.getAttribute('aria-valuemax')).toBe('160');
    expect(handle.getAttribute('aria-valuenow')).toBe('160');
    expect(shell.style.getPropertyValue('--project-terminal-height')).toBe('160px');
  }

  expect(commit).not.toHaveBeenCalled();
  pointer('pointerup', 390);
  expect(commit.mock.calls).toEqual([[160]]);
  expect(handle.getAttribute('aria-valuemax')).toBe('160');
  expect(handle.getAttribute('aria-valuenow')).toBe('160');
});

it('reports the CSS cap below the minimum without overwriting the stored preference', () => {
  const { handle, resize, commit, pointer } = fixture();
  pointer('pointerdown', 372);
  pointer('pointermove', 412);
  resize(240);

  for (const attr of ['aria-valuemin', 'aria-valuemax', 'aria-valuenow']) {
    expect(handle.getAttribute(attr)).toBe('96');
  }

  pointer('pointerup', 412);
  fireEvent.keyDown(handle, { key: 'ArrowUp' });
  expect(commit).not.toHaveBeenCalled();
  resize(620);
  expect(handle.getAttribute('aria-valuemin')).toBe('120');
  expect(handle.getAttribute('aria-valuenow')).toBe('248');
});
