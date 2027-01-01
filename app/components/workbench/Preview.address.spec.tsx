/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { atom } from 'nanostores';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Preview } from './Preview';
import { currentPreviewAddress } from './preview-address';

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
  const frame = view.getByTestId('preview-iframe') as HTMLIFrameElement;
  const input = view.getByTitle('idePanels.preview.url') as HTMLInputElement;
  const base = window.location.origin;

  input.focus();
  fireEvent.change(input, { target: { value: 'beta?q=2#y' } });
  fireEvent.keyDown(input, { key: 'Enter' });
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

it('rejects unreadable, out-of-scope and opaque documents', () => {
  const frame = document.createElement('iframe');
  const base = window.location.origin;
  expect(currentPreviewAddress(frame, base)).toBeUndefined();

  for (const href of [
    'about:blank',
    'https://other.invalid/path',
    `${base}/preview-other`,
    `blob:${base}/preview/id`,
  ]) {
    Object.defineProperty(frame, 'contentDocument', { configurable: true, value: { location: { href } } });
    expect(currentPreviewAddress(frame, `${base}/preview`)).toBeUndefined();
  }

  Object.defineProperty(frame, 'contentDocument', {
    get() {
      throw new DOMException('Denied', 'SecurityError');
    },
  });
  expect(currentPreviewAddress(frame, base)).toBeUndefined();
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

it('clears an unreadable address, blocks stale actions and recovers on a readable load', () => {
  const view = render(<Preview setSelectedElement={() => undefined} autoStart={false} />);
  const frame = view.getByTestId('preview-iframe') as HTMLIFrameElement;
  const input = view.getByTitle('idePanels.preview.url') as HTMLInputElement;

  const actions = ['back', 'forward', 'refresh', 'copyUrl', 'openBrowser'].map(
    (name) => view.getByTitle(`idePanels.preview.${name}`) as HTMLButtonElement,
  );

  const documentAccess = vi.spyOn(frame, 'contentDocument', 'get').mockReturnValue(null);
  fireEvent.load(frame);
  expect(input.value).toBe('');
  expect(input.placeholder).toBe('idePanels.preview.addressUnavailable');
  expect(input.disabled).toBe(false);
  expect(actions.every((button) => button.disabled)).toBe(true);
  fireEvent.click(actions[4]);
  expect(window.open).not.toHaveBeenCalled();
  documentAccess.mockRestore();
  fireEvent.load(frame);
  expect(input.value).toBe(`${window.location.origin}/`);
  expect(actions.every((button) => !button.disabled)).toBe(true);
});
