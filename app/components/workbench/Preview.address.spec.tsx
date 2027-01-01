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

  fireEvent.click(view.getByTitle('idePanels.preview.windowOptions'));
  actions.push(view.getByRole('button', { name: 'idePanels.preview.newTab' }) as HTMLButtonElement);

  const documentAccess = vi.spyOn(frame, 'contentDocument', 'get').mockReturnValue(null);
  fireEvent.load(frame);
  expect(input.value).toBe('');
  expect(input.placeholder).toBe('idePanels.preview.addressUnavailable');
  expect(input.disabled).toBe(false);
  expect(actions.every((button) => button.disabled)).toBe(true);
  fireEvent.click(actions[4]);
  fireEvent.click(actions[5]);
  expect(window.open).not.toHaveBeenCalled();
  documentAccess.mockRestore();
  fireEvent.load(frame);
  expect(input.value).toBe(`${window.location.origin}/`);
  expect(actions.every((button) => !button.disabled)).toBe(true);
});

it('leaves viewport settings usable when a static preview has no port to open', async () => {
  const { workbenchStore } = await import('~/lib/stores/workbench');
  const previews = workbenchStore.previews.get();
  const files = workbenchStore.files.get();

  try {
    workbenchStore.previews.set([]);
    workbenchStore.files.set({ 'index.html': { type: 'file', content: '<h1>Toolbar audit</h1>', isBinary: false } });

    const view = render(<Preview setSelectedElement={() => undefined} autoStart={false} />);
    expect(view.getByTestId('preview-iframe').hasAttribute('srcdoc')).toBe(true);
    fireEvent.click(view.getByTitle('idePanels.preview.windowOptions'));

    for (const key of ['newTab', 'windowShort']) {
      const action = view.getByRole('button', { name: `idePanels.preview.${key}` }) as HTMLButtonElement;
      expect(action.disabled).toBe(true);
      fireEvent.click(action);
    }

    const presets = view.container.querySelectorAll<HTMLButtonElement>('.bolt-preview-window-size');
    expect(presets).toHaveLength(12);

    for (const preset of presets) {
      expect(preset.disabled).toBe(true);
      fireEvent.click(preset);
    }

    for (const key of ['back', 'forward']) {
      expect((view.getByTitle(`idePanels.preview.${key}`) as HTMLButtonElement).disabled).toBe(true);
    }

    expect(window.open).not.toHaveBeenCalled();
    expect(view.getByText('idePanels.preview.portRequired')).toBeTruthy();

    const frame = view.getByTestId('preview-iframe');
    const toggle = view.getByRole('button', { name: 'idePanels.preview.showDeviceFrame' });
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(toggle.getAttribute('aria-describedby')).toBe(view.getByText('idePanels.preview.portRequired').id);
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(view.getByTestId('preview-iframe')).toBe(frame);
    expect(frame.style.width).toContain('375px');
    fireEvent.click(view.getByRole('button', { name: 'idePanels.preview.landscapeMode' }));
    expect(frame.style.width).toContain('667px');
    fireEvent.click(toggle);
    expect(frame.style.width).toBe('');
  } finally {
    cleanup();
    workbenchStore.previews.set(previews);
    workbenchStore.files.set(files);
  }
});

it.each([true, false])('opens all 12 presets from the port even when readability is %s', (readable) => {
  const view = render(<Preview setSelectedElement={() => undefined} autoStart={false} />);
  const frame = view.getByTestId('preview-iframe') as HTMLIFrameElement;

  if (!readable) {
    vi.spyOn(frame, 'contentDocument', 'get').mockReturnValue(null);
  }

  fireEvent.load(frame);

  const trigger = view.getByTitle('idePanels.preview.windowOptions');
  fireEvent.click(trigger);
  fireEvent.click(view.getByRole('button', { name: 'idePanels.preview.showDeviceFrame' }));

  for (let i = 0; i < 12; i++) {
    const presets = view.container.querySelectorAll<HTMLButtonElement>('.bolt-preview-window-size');
    expect(presets).toHaveLength(12);

    const [width, height] = presets[i].querySelector('small')!.textContent!.split(' × ');
    fireEvent.click(presets[i]);
    expect(window.open).toHaveBeenNthCalledWith(
      i + 1,
      window.location.origin,
      '_blank',
      expect.stringContaining(`width=${width},height=${height},`),
    );
    fireEvent.click(trigger);
  }
});
