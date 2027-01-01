import { renderToStaticMarkup } from 'react-dom/server';
import type { LoaderFunctionArgs } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loader as bySlug } from './$accountSlug.$projectSlug';
import ProjectIdeRoute, { loader as byId } from './projects.$projectId.ide';

// The unavailable page must render without starting the IDE or loading project tools.
vi.mock('~/components/chat/PendingComposerShell', () => ({}));
vi.mock('~/components/workbench/ProjectResourcesPanel', () => ({}));
vi.mock('~/lib/runtime/ProjectWorkspaceProvider', () => ({}));
vi.mock('~/lib/stores/workbench', () => ({}));

const page = vi.hoisted(() => ({ language: 'fr', data: { verificationUnavailable: true } }));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: page }) }));
vi.mock('react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-router')>()),
  useLoaderData: () => page.data,
  useSearchParams: () => [new URLSearchParams()],
}));

afterEach(() => vi.unstubAllGlobals());

const routes = [
  { path: '/projects/demo/ide', loader: byId, params: { projectId: 'demo' } },
  { path: '/@team/demo', loader: bySlug, params: { accountSlug: '@team', projectSlug: 'demo' } },
];

describe.each(routes)('project verification on $path', ({ path, loader, params }) => {
  const url = new URL(path + '?workspace=one&lang=fr', 'http://localhost');
  const load = () => loader({ request: new Request(url), params, context: {} } as LoaderFunctionArgs);

  it.each(['network', 'timeout', '503'])('returns only a retry state on %s', async (failure) => {
    const fetch = vi.fn(async () => {
      if (failure === '503') {
        return Response.json({ error: 'synthetic upstream detail' }, { status: 503 });
      }

      throw failure === 'timeout' ? new DOMException('timeout', 'TimeoutError') : new TypeError('offline');
    });

    vi.stubGlobal('fetch', fetch);

    const result = await load();

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(result.data).toEqual({ verificationUnavailable: true });
    expect(result.init?.status).toBe(503);

    const headers = new Headers(result.init?.headers);

    expect(headers.get('cache-control')).toBe('no-store');
    expect(headers.get('content-language')).toBe('fr');
    expect(headers.has('location')).toBe(false);
  });

  it.each([
    [401, 'UNAUTHORIZED', '/login?returnTo=' + encodeURIComponent(url.pathname + url.search)],
    [403, 'MFA_REQUIRED', '/mfa-setup'],
    [403, 'FORBIDDEN', null],
    [404, 'NOT_FOUND', null],
  ] as const)('preserves %i %s', async (status, code, location) => {
    vi.stubGlobal('fetch', async () => Response.json({ code }, { status }));

    const result = await load().catch((error: unknown) => error);

    expect(result).toBeInstanceOf(Response);
    expect((result as Response).status).toBe(location ? 302 : status);
    expect((result as Response).headers.get('location')).toBe(location);
  });
});

it('discards resolved project details if the next check fails', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        project: { id: 'synthetic', slug: 'demo', name: 'Synthetic title' },
        organization: { slug: 'team' },
      }),
    )
    .mockResolvedValueOnce(new Response(null, { status: 503 }));

  vi.stubGlobal('fetch', fetch);

  const result = await bySlug({
    request: new Request('http://localhost/@team/demo'),
    params: { accountSlug: '@team', projectSlug: 'demo' },
    context: {},
  } as LoaderFunctionArgs);

  expect(fetch).toHaveBeenCalledTimes(2);
  expect(result.data).toEqual({ verificationUnavailable: true });
  expect(result.init?.status).toBe(503);
});

it.each([
  ['fr', 'Impossible de vérifier votre accès', 'Réessayer'],
  ['en', 'We can’t verify your access', 'Try again'],
])('renders a localized %s retry page', (language, title, retry) => {
  page.language = language;

  const html = renderToStaticMarkup(<ProjectIdeRoute />);

  expect(html).toContain(title);
  expect(html).toContain('type="button"');
  expect(html).toContain(retry);
});
