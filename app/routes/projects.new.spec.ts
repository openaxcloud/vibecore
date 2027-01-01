/**
 * @vitest-environment node
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { action, loader } from './projects.new';
import { toResponse } from '~/lib/test/rr7-data';

const ORIGINAL_ENV = {
  SAAS_API_URL: process.env.SAAS_API_URL,
  API_BASE_URL: process.env.API_BASE_URL,
  NODE_ENV: process.env.NODE_ENV,
};

function jsonResponse(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function buildActionArgs(fields: Record<string, string>): Parameters<typeof action>[0] {
  const body = new URLSearchParams(fields).toString();

  return {
    request: new Request('https://app.e-code.ai/projects/new', {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        cookie: 'vc_session=session-token',
      },
      body,
    }),
    params: {},
    context: { cloudflare: { env: {}, cf: {}, ctx: {}, caches: {} } } as unknown as Parameters<
      typeof action
    >[0]['context'],
  };
}

type QueuedPromptBody = {
  state: {
    chat: {
      firstProjectIdea: { messageId: string; contentSha256: string; offset: number };
      pendingPrompt: {
        id: string;
        prompt: string;
        model: string;
        provider: string;
        createdAt: string;
      };
    };
  };
};

describe('projects/new action', () => {
  beforeEach(() => {
    process.env.SAAS_API_URL = 'https://api.example.com';
    delete process.env.API_BASE_URL;
    process.env.NODE_ENV = 'test';
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(ORIGINAL_ENV) as Array<[string, string | undefined]>) {
      if (value === undefined) {
        delete (process.env as Record<string, string | undefined>)[key];
      } else {
        (process.env as Record<string, string>)[key] = value;
      }
    }

    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([503, 429, 'offline', 'missing id'] as const)('holds both handoffs while identity is %s', async (failure) => {
    const calls: string[] = [];

    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname;
      calls.push(path);

      if (path === '/orgs') {
        return jsonResponse({ organizations: [{ id: 'org_1' }] });
      }

      if (failure === 'offline') {
        throw new TypeError('offline');
      }

      return jsonResponse({ user: { id: ' ' } }, typeof failure === 'number' ? failure : 200);
    });

    const args = buildActionArgs({ prompt: 'A synthetic project for review' });

    const request = new Request('http://localhost/projects/new', {
      headers: { cookie: `ecode_relais_idee=${'x'.repeat(32)}` },
    });

    const result = await loader({ ...args, request }).catch((error: Response) => error);

    expect(result).toBeInstanceOf(Response);

    if (result instanceof Response) {
      expect(result.status).toBe(503);
      expect(result.headers.has('set-cookie')).toBe(false);
      expect(await result.json()).toEqual({ code: 'PROJECT_IDENTITY_UNAVAILABLE' });
    }

    const blocked = toResponse(await action(args));
    expect(blocked.status).toBe(503);
    expect(args.request.bodyUsed).toBe(false);
    expect(calls).toEqual(['/orgs', '/auth/me', '/orgs', '/auth/me']);
  });

  it.each([
    [401, 'AUTH_REQUIRED', '/login?returnTo=%2Fprojects%2Fnew'],
    [403, 'MFA_REQUIRED', '/mfa-setup'],
  ] as const)('preserves the %s session redirect', async (status, code, destination) => {
    const upstream = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ organizations: [{ id: 'org_1' }] }))
      .mockResolvedValueOnce(jsonResponse({ code }, status));
    vi.stubGlobal('fetch', upstream);

    const request = new Request('http://localhost/projects/new', { headers: { accept: 'text/html' } });
    const result = await loader({ ...buildActionArgs({}), request }).catch((error: Response) => error);

    expect(result).toBeInstanceOf(Response);

    if (result instanceof Response) {
      expect(result.headers.get('location')).toBe(destination);
    }

    expect(upstream).toHaveBeenCalledTimes(2);
  });

  it.each([
    [401, 'AUTH_REQUIRED', '/login?returnTo=%2Fprojects%2Fnew'],
    [403, 'MFA_REQUIRED', '/mfa-setup'],
    [403, 'FORBIDDEN', null],
  ] as const)('stops the POST before reading a prompt on %s %s', async (status, code, location) => {
    const upstream = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ organizations: [{ id: 'org_1' }] }))
      .mockResolvedValueOnce(jsonResponse({ code }, status));
    vi.stubGlobal('fetch', upstream);

    const args = buildActionArgs({ prompt: 'Synthetic idea for review' });
    const result = await action(args).catch((error: Response) => error);

    expect(result).toBeInstanceOf(Response);

    if (result instanceof Response) {
      expect(result.status).toBe(location ? 302 : 403);
      expect(result.headers.get('location')).toBe(location);
    }

    expect(args.request.bodyUsed).toBe(false);
    expect(upstream).toHaveBeenCalledTimes(2);
  });

  it('keeps the relay through reload and consumes it only after identity recovers', async () => {
    const idea = 'Une liste de tâches & idées 🧪';

    let available = false;

    const calls: string[] = [];

    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname;

      calls.push(path);

      switch (path) {
        case '/orgs':
          return jsonResponse({ organizations: [{ id: 'org_1' }] });
        case '/auth/me':
          return available ? jsonResponse({ user: { id: 'fixture' } }) : jsonResponse({}, 503);
        case '/providers/enabled':
          return jsonResponse({});
        case '/idea-relays/consume':
          return jsonResponse({ idea });
        default:
          throw new Error('Unexpected request');
      }
    });

    const load = () =>
      loader({
        ...buildActionArgs({}),
        request: new Request('http://localhost/projects/new', {
          headers: { cookie: `ecode_relais_idee=${'x'.repeat(32)}` },
        }),
      });

    await expect(load()).rejects.toMatchObject({ status: 503 });
    await expect(load()).rejects.toMatchObject({ status: 503 });
    expect(calls).toEqual(['/orgs', '/auth/me', '/orgs', '/auth/me']);
    available = true;

    const result = await load();

    expect(result.data.userId).toBe('fixture');
    expect(result.data.ideeRelayee?.idea).toBe(idea);
    expect(new Headers(result.init?.headers).get('set-cookie')).toContain('Max-Age=0');
    expect(calls.filter((path) => path === '/idea-relays/consume')).toHaveLength(1);
  });

  it('queues the initial project prompt in IDE state and redirects with a short URL', async () => {
    let fromAiBody: Record<string, unknown> | undefined;
    let ideStateBody: QueuedPromptBody | undefined;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);

        if (String(input).endsWith('/auth/me')) {
          return jsonResponse({ user: { id: 'fixture' } });
        }

        if (url === 'https://api.example.com/orgs') {
          return jsonResponse({ organizations: [{ id: 'org_1' }] });
        }

        if (url === 'https://api.example.com/orgs/org_1/projects/from-ai') {
          fromAiBody = JSON.parse(String(init?.body)) as Record<string, unknown>;

          return jsonResponse({ project: { id: 'project_1' } }, 201);
        }

        if (url === 'https://api.example.com/projects/project_1/ide-state') {
          ideStateBody = JSON.parse(String(init?.body)) as QueuedPromptBody;

          return jsonResponse({ ideState: { state: ideStateBody.state, version: 1 } });
        }

        throw new Error(`Unexpected fetch: ${url}`);
      }),
    );

    const response = toResponse(
      await action(
        buildActionArgs({
          prompt: 'Build a production analytics dashboard',
          artifactType: 'web',
          provider: 'OpenAI',
          model: 'gpt-4o',
        }),
      ),
    );

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('/projects/project_1/ide');
    expect(response.headers.get('location')).not.toContain('prompt=');
    expect(response.headers.get('location')).not.toContain('model=');
    expect(response.headers.get('location')).not.toContain('provider=');

    expect(fromAiBody?.prompt).toEqual(expect.stringContaining('<vibecore_project_brief>'));
    expect(fromAiBody?.prompt).toEqual(expect.stringContaining('SIZE THE APP TO THE IDEA'));
    expect(fromAiBody?.prompt).toEqual(expect.stringContaining('Build a production analytics dashboard'));

    const pendingPrompt = ideStateBody?.state?.chat?.pendingPrompt;

    if (!pendingPrompt) {
      throw new Error('expected pendingPrompt to be queued in IDE state');
    }

    expect(pendingPrompt).toMatchObject({
      prompt: fromAiBody?.prompt,
      model: 'gpt-4o',
      provider: 'OpenAI',
    });

    const binding = ideStateBody!.state.chat.firstProjectIdea;
    expect(binding.messageId).toBe(pendingPrompt.id);
    expect(pendingPrompt.prompt.slice(binding.offset)).toBe('Build a production analytics dashboard');
    expect(binding.contentSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(pendingPrompt.id).toEqual(expect.any(String));
    expect(pendingPrompt.createdAt).toEqual(expect.any(String));
  });

  it('keeps long prompts out of the redirect Location header', async () => {
    const longPrompt = `Build a production scheduling workspace ${'with calendar approvals '.repeat(250)}`.slice(
      0,
      7_900,
    );

    let queuedPromptLength = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);

        if (String(input).endsWith('/auth/me')) {
          return jsonResponse({ user: { id: 'fixture' } });
        }

        if (url === 'https://api.example.com/orgs') {
          return jsonResponse({ organizations: [{ id: 'org_1' }] });
        }

        if (url === 'https://api.example.com/orgs/org_1/projects/from-ai') {
          return jsonResponse({ project: { id: 'project_long' } }, 201);
        }

        if (url === 'https://api.example.com/projects/project_long/ide-state') {
          const body = JSON.parse(String(init?.body)) as QueuedPromptBody;
          queuedPromptLength = body.state.chat.pendingPrompt.prompt.length;

          return jsonResponse({ ideState: { state: body.state, version: 1 } });
        }

        throw new Error(`Unexpected fetch: ${url}`);
      }),
    );

    const response = toResponse(
      await action(
        buildActionArgs({
          prompt: longPrompt,
          artifactType: 'web',
          provider: 'OpenAI',
          model: 'gpt-4o',
        }),
      ),
    );

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('/projects/project_long/ide');
    expect(response.headers.get('location')!.length).toBeLessThan(128);
    expect(queuedPromptLength).toBeGreaterThan(longPrompt.length);
  });

  it('returns an inline error when AI project creation hits the project quota', async () => {
    let attemptedFallbackCreate = false;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);

        if (String(input).endsWith('/auth/me')) {
          return jsonResponse({ user: { id: 'fixture' } });
        }

        if (url === 'https://api.example.com/orgs') {
          return jsonResponse({ organizations: [{ id: 'org_1' }] });
        }

        if (url === 'https://api.example.com/orgs/org_1/projects/from-ai') {
          return jsonResponse({ error: 'Quota exceeded for projects.count', code: 'QUOTA_EXCEEDED' }, 429);
        }

        if (url === 'https://api.example.com/orgs/org_1/projects') {
          attemptedFallbackCreate = true;
          return jsonResponse({ project: { id: 'project_fallback' } }, 201);
        }

        throw new Error(`Unexpected fetch: ${url}`);
      }),
    );

    const response = (await action(
      buildActionArgs({
        prompt: 'Build a production analytics dashboard',
        artifactType: 'web',
        provider: 'OpenAI',
        model: 'gpt-4o',
      }),
    )) as { error?: string; kind?: string };

    expect(response.error).toMatch(/project limit/i);
    expect(response.kind).toBe('quota');
    expect(attemptedFallbackCreate).toBe(false);
  });

  it.each([
    ['fr', 'Votre rôle dans cette organisation ne permet pas de créer un projet.'],
    ['en', 'Your role in this organization does not allow you to create a project.'],
  ])('explains project creation permission in %s', async (lang, message) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).endsWith('/auth/me')) {
          return jsonResponse({ user: { id: 'fixture' } });
        }

        if (String(input).endsWith('/orgs')) {
          return jsonResponse({ organizations: [{ id: 'org_1' }] });
        }

        if (String(input).endsWith('/orgs/org_1/projects')) {
          return jsonResponse({ code: 'RBAC_FORBIDDEN' }, 403);
        }

        throw new Error('Unexpected request');
      }),
    );

    const args = buildActionArgs({ name: 'Sample', artifactType: 'web' });
    args.request.headers.set('accept-language', lang);
    expect(await action(args)).toEqual({ error: message });
  });

  it('returns an inline error when blank project creation hits the project quota', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);

        if (String(input).endsWith('/auth/me')) {
          return jsonResponse({ user: { id: 'fixture' } });
        }

        if (url === 'https://api.example.com/orgs') {
          return jsonResponse({ organizations: [{ id: 'org_1' }] });
        }

        if (url === 'https://api.example.com/orgs/org_1/projects') {
          return jsonResponse({ error: 'Quota exceeded for projects.count', code: 'QUOTA_EXCEEDED' }, 429);
        }

        throw new Error(`Unexpected fetch: ${url}`);
      }),
    );

    const response = (await action(
      buildActionArgs({
        name: 'Manual project',
        artifactType: 'web',
        provider: 'OpenAI',
        model: 'gpt-4o',
      }),
    )) as { error?: string; kind?: string };

    expect(response.error).toMatch(/project limit/i);
    expect(response.kind).toBe('quota');
  });
});
