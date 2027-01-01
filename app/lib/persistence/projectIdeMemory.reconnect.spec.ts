// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearProjectIdeMemoryCacheForTest, saveProjectIdeMemory } from './projectIdeMemory';

beforeEach(() => {
  vi.useFakeTimers();
  clearProjectIdeMemoryCacheForTest();
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function offlineWorkspace() {
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  const attempts: string[] = [];
  const saved: string[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const panel = JSON.parse(String(init.body)).state.ui.activeWorkspacePanel;
    attempts.push(url);

    if (!navigator.onLine) {
      throw new TypeError('offline');
    }

    saved.push(panel);

    return new Response('{}', { headers: { etag: '"2"' } });
  });

  return {
    attempts,
    saved,
    reconnect() {
      online.mockReturnValue(true);
      window.dispatchEvent(new Event('online'));
    },
  };
}

it.each([4000, 24000])('saves the selected workspace tab once on reconnect after %i ms offline', async (duration) => {
  const network = offlineWorkspace();
  const save = saveProjectIdeMemory('demo', { ui: { activeWorkspacePanel: 'env' } }, 'workspace');
  const result = save.catch(() => 'failed');
  await vi.advanceTimersByTimeAsync(duration);
  network.reconnect();
  network.reconnect();
  await vi.advanceTimersByTimeAsync(0);
  expect(network.saved).toEqual(['env']);
  expect(network.attempts).toEqual(Array(2).fill('/api/workspaces/workspace/ide-state'));
  expect(await result).toBeUndefined();
  await vi.advanceTimersByTimeAsync(20000);
  expect(network.saved).toEqual(['env']);
});

it('coalesces offline history changes into the last selection even inside the debounce window', async () => {
  const network = offlineWorkspace();
  const first = saveProjectIdeMemory('demo', { ui: { activeWorkspacePanel: 'env' } }, 'workspace');
  await vi.advanceTimersByTimeAsync(4000);

  const last = saveProjectIdeMemory('demo', { ui: { activeWorkspacePanel: 'secrets' } }, 'workspace');
  network.reconnect();
  await vi.advanceTimersByTimeAsync(0);
  expect(network.saved).toEqual(['secrets']);
  await vi.advanceTimersByTimeAsync(20000);
  await Promise.all([first, last]);
  expect(network.saved).toEqual(['secrets']);
});

it('leaves unrelated saves on the normal retry schedule', async () => {
  const network = offlineWorkspace();
  const save = saveProjectIdeMemory('demo', { ui: { agentWidth: 520 } }, 'workspace');
  await vi.advanceTimersByTimeAsync(1500);
  network.reconnect();
  await vi.advanceTimersByTimeAsync(999);
  expect(network.attempts).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1);
  await save;
  expect(network.attempts).toHaveLength(2);
});

it('does not wake the backoff for a server error when the browser goes offline', async () => {
  const network = offlineWorkspace();

  const put = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValue(new Response('{}'));
  vi.stubGlobal('fetch', put);

  const save = saveProjectIdeMemory('demo', { ui: { activeWorkspacePanel: 'env' } }, 'workspace');
  await vi.advanceTimersByTimeAsync(1500);
  network.reconnect();
  await vi.advanceTimersByTimeAsync(999);
  expect(put).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  await save;
  expect(put).toHaveBeenCalledTimes(2);
});
