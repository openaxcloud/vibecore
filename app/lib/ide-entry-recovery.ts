/**
 * Classic script in the SSR document, before React Router requests its modules.
 * Keep the source static (no route, translation or user data in executable code).
 * The existing localized alert is shared with the catalogue loader.
 */
export const ideEntryRecoveryScript = `(function () {
  var recovery = document.querySelector('[data-ecode-startup-recovery]');
  var retry = recovery && recovery.querySelector('button');
  if (!retry || !document.querySelector('[data-ecode-ide-boot-splash]')) return;

  function reload() {
    window.location.reload();
  }

  var timer = window.setTimeout(function () {
    retry.addEventListener('click', reload, { once: true });
    recovery.hidden = false;
    retry.focus();
  }, 12000);

  document.addEventListener('ecode:entry-ready', function () {
    window.clearTimeout(timer);
    retry.removeEventListener('click', reload);
    recovery.hidden = true;
  }, { once: true });
})();`;
