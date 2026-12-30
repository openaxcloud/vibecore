// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { observeStreamLifecycle } from './stream-lifecycle';

afterEach(() => {
  vi.restoreAllMocks();
});

it('resumes once when all observed suspension causes have cleared, and detaches on cleanup', () => {
  const resume = vi.fn();
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  const observer = observeStreamLifecycle(resume);

  expect(observer.paused()).toBe(true);
  window.dispatchEvent(new Event('pagehide'));
  window.dispatchEvent(new Event('offline'));
  visibility.mockReturnValue('visible');
  document.dispatchEvent(new Event('visibilitychange'));
  window.dispatchEvent(new Event('pageshow'));
  expect(observer.paused()).toBe(true);
  expect(resume).not.toHaveBeenCalled();
  window.dispatchEvent(new Event('online'));
  window.dispatchEvent(new Event('pageshow'));
  document.dispatchEvent(new Event('visibilitychange'));
  expect(observer.paused()).toBe(false);
  expect(resume).toHaveBeenCalledOnce();
  observer.dispose();
  window.dispatchEvent(new Event('pagehide'));
  window.dispatchEvent(new Event('pageshow'));
  expect(resume).toHaveBeenCalledOnce();
});

it('recognises a stream opened while already offline', () => {
  const resume = vi.fn();
  const network = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  const observer = observeStreamLifecycle(resume);

  expect(observer.paused()).toBe(true);
  network.mockReturnValue(true);
  window.dispatchEvent(new Event('online'));
  expect(observer.paused()).toBe(false);
  expect(resume).toHaveBeenCalledOnce();
  observer.dispose();
});
