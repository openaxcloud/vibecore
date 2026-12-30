/** @vitest-environment jsdom */
import { cleanup, render } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { MobileOverlayFocusProvider, useMobileOverlayFocus } from './MobileOverlayFocus';

const path = '/home/project/README.md';
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState({}, '', '/');
});

function Files({ paths, navigate }: { paths: string[]; navigate?: boolean }) {
  useLayoutEffect(() => {
    if (navigate) {
      window.history.replaceState({}, '', '/?panel=search');
    }
  }, [navigate]);

  const { rootRef } = useMobileOverlayFocus(true, true);

  return (
    <div ref={rootRef}>
      <div data-testid="mobile-files-panel">
        {paths.map((name, i) => (
          <button key={i} className="bolt-file-tree-node" data-vc-title-stash={name}>
            README.md
          </button>
        ))}
      </div>
    </div>
  );
}

function shell(key: string, paths: string[], navigate = false) {
  return (
    <MobileOverlayFocusProvider projectId="fixture" windowId="window">
      <Files key={key} paths={paths} navigate={navigate} />
    </MobileOverlayFocusProvider>
  );
}

it.each([
  { label: 'same path', paths: [path], expected: true },
  { label: 'different directory', paths: ['/other/README.md'], expected: false },
  { label: 'ambiguous row', paths: [path, path], expected: false },
  { label: 'changed URL', paths: [path], navigate: true, expected: false },
  { label: 'absent until later', paths: [], expected: false },
])('restores file focus only during an unambiguous handoff — $label', async ({ paths, navigate, expected }) => {
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([new DOMRect()] as unknown as DOMRectList);

  const view = render(shell('route', [path]));
  view.getByRole('button').focus();
  view.rerender(shell('chat', paths, navigate));
  expect(document.activeElement).toBe(expected ? view.getByRole('button') : document.body);

  if (!paths.length) {
    await Promise.resolve();
    view.rerender(shell('chat', [path]));
    expect(document.activeElement).toBe(document.body);
  }
});
