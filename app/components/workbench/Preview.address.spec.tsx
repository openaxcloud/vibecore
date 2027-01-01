/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { atom } from 'nanostores';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Preview } from './Preview';

vi.mock('~/lib/stores/workbench', () => ({
  workbenchStore: {
    previewStoppedByUser: atom(false),
    previews: atom([{ port: 5173, ready: true, serving: true, baseUrl: window.location.origin }]),
    workspaceLoading: atom(false),
    workspaceStatus: atom(undefined),
    workspaceLogs: atom([]),
    workspaceError: atom(undefined),
    files: atom({}),
    previewServerState: atom({ status: 'running' }),
    refreshRuntimePorts: vi.fn().mockResolvedValue(undefined),
    isPreviewServerStarting: () => false,
  },
}));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({ i18n: { language: 'en' }, t: (key: string) => key }),
}));
beforeEach(() => {
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  );
  vi.stubGlobal('open', vi.fn());
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('keeps the frame history distinct from src, discards drafts and opens the current document', () => {
  const view = render(<Preview setSelectedElement={() => undefined} autoStart={false} />);

  let frame = view.getByTestId('preview-iframe') as HTMLIFrameElement;

  const input = view.getByTitle('idePanels.preview.url') as HTMLInputElement;
  const base = window.location.origin;

  input.focus();
  fireEvent.change(input, { target: { value: 'beta?q=2#y' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  frame = view.getByTestId('preview-iframe') as HTMLIFrameElement;
  expect(frame.src).toBe(`${base}/beta?q=2#y`);
  fireEvent.load(frame);

  const win = frame.contentWindow!;
  win.history.replaceState(null, '', '/alpha?q=1#x');
  fireEvent.popState(win);
  expect(input.value).toBe(`${base}/alpha?q=1#x`);
  expect(frame.src).toBe(`${base}/beta?q=2#y`);
  fireEvent.focus(input);
  expect(input.closest('.bolt-preview-addressbar')?.getAttribute('data-edition')).toBe('true');
  fireEvent.change(input, { target: { value: 'unsubmitted' } });
  fireEvent.blur(input);
  expect(input.value).toBe(`${base}/alpha?q=1#x`);
  fireEvent.click(view.getByTitle('idePanels.preview.openBrowser'));
  expect(window.open).toHaveBeenCalledWith(input.value, '_blank', 'noopener,noreferrer');
});

it('tracks pushState and replaceState without changing the frame src or patching history', () => {
  vi.useFakeTimers();

  try {
    const view = render(<Preview setSelectedElement={() => undefined} autoStart={false} />);
    const frame = view.getByTestId('preview-iframe') as HTMLIFrameElement;
    const input = view.getByTitle('idePanels.preview.url') as HTMLInputElement;
    const src = frame.src;
    const history = frame.contentWindow!.history;
    const push = history.pushState;
    const replace = history.replaceState;
    fireEvent.load(frame);

    history.pushState(null, '', '/one?x=1#item');
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(input.value).toBe(`${window.location.origin}/one?x=1#item`);
    history.replaceState(null, '', '/two?x=2#item');
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(input.value).toBe(`${window.location.origin}/two?x=2#item`);
    expect(frame.src).toBe(src);
    expect(history.pushState).toBe(push);
    expect(history.replaceState).toBe(replace);
    view.unmount();
  } finally {
    vi.useRealTimers();
  }
});
