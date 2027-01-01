// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { markProjectOffline, projectNeedsVerification, verifyProjectReconnect } from './project-reconnect';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('backs off after a failed status, malformed body or different project and stops after success', async () => {
  vi.useFakeTimers();

  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ projectId: 'beta' }, { status: 503 }))
    .mockResolvedValueOnce(new Response('<html>Login</html>'))
    .mockResolvedValueOnce(Response.json({ projectId: 'alpha' }))
    .mockResolvedValueOnce(Response.json({ projectId: 'beta' }));

  const verified = vi.fn();

  vi.stubGlobal('fetch', fetch);
  verifyProjectReconnect('beta', verified);
  await vi.advanceTimersByTimeAsync(6999);
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(verified).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(verified).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(60000);
  expect(fetch).toHaveBeenCalledTimes(4);
});

it('ignores late results after a new outage, project change or unmount', async () => {
  vi.useFakeTimers();

  const fetch = vi.fn().mockResolvedValue(Response.json({ projectId: 'beta' }));
  const verified = vi.fn();

  vi.stubGlobal('fetch', fetch);

  const stop = verifyProjectReconnect('beta', verified);

  stop();
  expect(fetch.mock.calls[0][1].signal.aborted).toBe(true);
  await vi.advanceTimersByTimeAsync(60000);
  expect(verified).not.toHaveBeenCalled();
  expect(fetch).toHaveBeenCalledOnce();
});

it('keeps the outage through composer handoff until the replacement verifies that project', async () => {
  vi.useFakeTimers();

  const fetch = vi.fn().mockImplementation(async () => Response.json({ projectId: 'handoff' }));
  const verified = vi.fn();

  vi.stubGlobal('fetch', fetch);
  markProjectOffline('handoff');

  const stop = verifyProjectReconnect('handoff', verified);

  stop();
  await vi.advanceTimersByTimeAsync(0);
  expect(projectNeedsVerification('handoff')).toBe(true);
  expect(projectNeedsVerification('different')).toBe(false);
  verifyProjectReconnect('handoff', verified);
  await vi.advanceTimersByTimeAsync(0);
  expect(verified).toHaveBeenCalledOnce();
  expect(projectNeedsVerification('handoff')).toBe(false);
});
