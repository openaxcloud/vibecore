import { afterEach, expect, it, vi } from 'vitest';
import { loader } from './projects.$projectId.deployments';
import type { EnterpriseLoaderArgs } from '~/lib/enterprise-api.server';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function detect(language: string) {
  return loader({
    request: new Request(`https://app.test/projects/demo/deployments?detect=1&lang=${language}`, {
      headers: { 'accept-language': language },
    }),
    params: { projectId: 'demo' },
  } as EnterpriseLoaderArgs);
}

for (const [language, reason, timeout] of [
  ['fr', 'L’espace de travail démarre.', 'Le délai de détection du déploiement a expiré. Réessayez.'],
  ['en', 'Workspace is starting.', 'Deployment detection timed out. Try again.'],
]) {
  it(`retains the late API reason but never invents one after timeout in ${language}`, async () => {
    vi.useFakeTimers();
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((milliseconds) => {
      const timer = new AbortController();
      setTimeout(() => timer.abort(), milliseconds);

      return timer.signal;
    });

    const pending = { mode: 'unknown', pending: true, reason, reasonCode: 'WORKSPACE_PENDING' };

    let delay = 32_000;
    vi.stubGlobal(
      'fetch',
      (_url: string, { signal }: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
          setTimeout(() => resolve(Response.json(pending)), delay);
        }),
    );

    const late = detect(language);
    await vi.advanceTimersByTimeAsync(delay);
    expect(await late).toMatchObject({ data: { detected: pending } });

    delay = 50_000;

    const stalled = detect(language);
    await vi.advanceTimersByTimeAsync(delay);
    expect(await stalled).toMatchObject({ data: { detected: { mode: 'unknown', pending: true, reason: timeout } } });
  });
}
