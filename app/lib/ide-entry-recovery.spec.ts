/** @vitest-environment jsdom */
import { runInNewContext } from 'node:vm';
import { afterEach, expect, it, vi } from 'vitest';
import { startCatalogueHydration } from './i18n/startup-catalogues';
import { ideEntryRecoveryScript } from './ide-entry-recovery';

function boot(ide = true) {
  vi.useFakeTimers();
  document.body.innerHTML =
    '<section data-ecode-startup-recovery hidden><button>Retry</button></section>' +
    (ide ? '<main data-ecode-ide-boot-splash></main>' : '');

  const reload = vi.fn();
  runInNewContext(ideEntryRecoveryScript, { document, window: { setTimeout, clearTimeout, location: { reload } } });

  return { reload, button: document.querySelector('button')!, recovery: document.querySelector('section')! };
}

afterEach(() => {
  document.dispatchEvent(new Event('ecode:entry-ready'));
  document.body.innerHTML = '';
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('waits for the IDE entry, then offers one manual reload without an automatic loop', () => {
  const { reload, button, recovery } = boot();

  vi.advanceTimersByTime(11999);
  expect(recovery.hidden).toBe(true);
  vi.advanceTimersByTime(1);
  expect(recovery.hidden).toBe(false);
  expect(document.activeElement).toBe(button);
  vi.advanceTimersByTime(60000);
  expect(reload).not.toHaveBeenCalled();
  button.click();
  button.click();
  expect(reload).toHaveBeenCalledTimes(1);
});

it('does not arm the timer without the SSR IDE splash', () => {
  const { recovery } = boot(false);

  vi.advanceTimersByTime(60000);
  expect(recovery.hidden).toBe(true);
});

it.each([100, 15000])('transfers retry to the catalogue loader after %i ms', async (delay) => {
  const { reload, button, recovery } = boot();
  const original = document.body.innerHTML;
  const load = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(undefined);
  const hydrate = vi.fn();

  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.advanceTimersByTime(delay);
  document.dispatchEvent(new Event('ecode:entry-ready'));
  expect(document.body.innerHTML).toBe(original);
  startCatalogueHydration(load, hydrate);
  await vi.advanceTimersByTimeAsync(0);
  expect(recovery.hidden).toBe(false);
  button.click();
  await vi.advanceTimersByTimeAsync(60000);
  expect(load).toHaveBeenCalledTimes(2);
  expect(hydrate).toHaveBeenCalledTimes(1);
  expect(reload).not.toHaveBeenCalled();
  expect(document.body.innerHTML).toBe(original);
});
