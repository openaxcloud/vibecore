/**
 * A suspended page cannot observe stream silence. Keep pagehide independent
 * from visibility (BFCache) and network state: events can arrive in any order.
 * On return allow queued frames a full observation window before timing out.
 */
export function observeStreamLifecycle(onResume: () => void) {
  let away = false;
  let offline = !navigator.onLine;

  const paused = () => away || offline || document.visibilityState === 'hidden';

  let suspended = paused();

  function update(event: Event) {
    if (event.type === 'pagehide' || event.type === 'pageshow') {
      away = event.type === 'pagehide';
    }

    if (event.type === 'offline' || event.type === 'online') {
      offline = event.type === 'offline';
    }

    const wasSuspended = suspended;
    suspended = paused();

    if (wasSuspended && !suspended) {
      onResume();
    }
  }

  const events = ['pagehide', 'pageshow', 'online', 'offline'];
  document.addEventListener('visibilitychange', update);
  events.forEach((event) => window.addEventListener(event, update));

  return {
    paused,
    dispose() {
      document.removeEventListener('visibilitychange', update);
      events.forEach((event) => window.removeEventListener(event, update));
    },
  };
}
