/*
 * PendingComposerShell hands off to a new BaseChat while history loads. Carry only
 * the outage flag across that handoff, never the request or the user's draft.
 */
const pendingProjects = new Set<string>();

export function projectNeedsVerification(projectId?: string) {
  return !!projectId && pendingProjects.has(projectId);
}

export function markProjectOffline(projectId: string) {
  pendingProjects.add(projectId);
}

// A browser "online" event only permits a retry. Never replay edits or touch other requests.
export function verifyProjectReconnect(projectId: string, onVerified: () => void) {
  let stopped = false;
  let retry: number | undefined;
  let delay = 1000;
  let controller: AbortController;

  async function check() {
    controller = new AbortController();

    const timeout = window.setTimeout(() => controller.abort(), 8000);

    let verified = false;

    try {
      const response = await fetch(`/api/projects/${encodeURIComponent(projectId)}/connectivity`, {
        cache: 'no-store',
        redirect: 'error',
        signal: controller.signal,
      });

      verified =
        response.ok &&
        ((await response.json()) as { projectId?: unknown } | null)?.projectId === projectId &&
        !controller.signal.aborted;
    } catch {
      // Keep the warning visible through timeouts, network failures and invalid responses.
    } finally {
      window.clearTimeout(timeout);
    }

    if (stopped || !navigator.onLine) {
      return;
    }

    if (verified) {
      pendingProjects.delete(projectId);
      onVerified();

      return;
    }

    retry = window.setTimeout(check, delay);
    delay = Math.min(delay * 2, 30000);
  }

  void check();

  return () => {
    stopped = true;
    window.clearTimeout(retry);
    controller.abort();
  };
}
