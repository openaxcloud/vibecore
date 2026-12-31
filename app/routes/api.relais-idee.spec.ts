import { expect, it, vi } from 'vitest';
import { action } from './api.relais-idee';

const { upstream } = vi.hoisted(() => ({ upstream: vi.fn() }));

vi.mock('~/lib/enterprise-api.server', async () => ({
  apiRequest: upstream,
  cookieSecure: () => '',
  json: (await import('react-router')).data,
}));

function submit() {
  const request = new Request('https://example.test/api/relais-idee', {
    method: 'POST',
    body: JSON.stringify({ idea: 'Synthetic idea', mode: 'full-app' }),
  });

  return action({ request } as Parameters<typeof action>[0]);
}

it.each([502, 429, 'transport', 'invalid token'])('does not replace the cookie on %s', async (failure) => {
  if (failure === 'invalid token') {
    upstream.mockResolvedValueOnce({ id: 'invalid' });
  } else {
    const error = typeof failure === 'number' ? new Response(null, { status: failure }) : new TypeError();

    upstream.mockRejectedValueOnce(error);
  }

  const response = await submit();

  expect(response.init?.status ?? 200).toBe(failure === 429 ? 429 : 502);
  expect(new Headers(response.init?.headers).has('set-cookie')).toBe(false);
  expect(response.data).toEqual({ ok: false });
});

it('acknowledges a valid relay with its opaque cookie', async () => {
  const id = 'a'.repeat(32);

  upstream.mockResolvedValueOnce({ id });

  const response = await submit();

  expect(response.init?.status ?? 200).toBe(200);
  expect(new Headers(response.init?.headers).get('set-cookie')).toContain(`ecode_relais_idee=${id};`);
  expect(response.data).toEqual({ ok: true });
});
