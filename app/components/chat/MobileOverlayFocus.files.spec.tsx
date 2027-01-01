/** @vitest-environment jsdom */
import { cleanup, render, renderHook } from '@testing-library/react';
import { useLayoutEffect, type ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { MobileOverlayFocusProvider, useExplicitFileChoice, useMobileOverlayFocus } from './MobileOverlayFocus';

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

it.each(['projectId', 'workspaceId', 'windowId'] as const)(
  'an explicit file choice survives shell replacement and resets on a new %s',
  (scope) => {
    const ids = { projectId: 'project', workspaceId: 'workspace', windowId: 'main' };

    let shell = 'loading';

    function Wrapper({ children }: { children: ReactNode }) {
      return (
        <MobileOverlayFocusProvider {...ids}>
          <div key={shell}>{children}</div>
        </MobileOverlayFocusProvider>
      );
    }

    const { result, rerender } = renderHook(useExplicitFileChoice, { wrapper: Wrapper });
    expect(result.current.current).toBe(false);
    result.current.current = true;
    shell = 'live';
    rerender();
    expect(result.current.current).toBe(true);
    ids[scope] = 'next';
    rerender();
    expect(result.current.current).toBe(false);
  },
);
