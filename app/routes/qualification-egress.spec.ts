import type { ActionFunctionArgs } from 'react-router';
import { expect, it, vi } from 'vitest';
import { action as repair } from './api.agent.self-repair';
import { action as chat } from './api.chat';
import { action as enhance } from './api.enhancer';
import { action as llmCall } from './api.llmcall';
import { qualificationIngress, signedQualificationIngress } from '~/lib/.server/qualification-ingress';

it('the dedicated ingress keeps its deny decision when the permit is lost', async () => {
  let configured = true;

  const handle = vi.fn(async (_request, context) =>
    Response.json({ present: Object.hasOwn(context, 'isolatedAnthropicQualification') }),
  );

  const ingress = qualificationIngress(() => (configured ? {} : undefined), handle);
  const send = (path: string) => ingress(new Request('http://fixture.invalid' + path, { method: 'POST' }));
  expect((await send('/api/chat')).status).toBe(200);
  configured = false;
  expect((await send('/api/chat')).status).toBe(503);

  for (const path of [
    '/api/enhancer',
    '/api/llmcall',
    '/api/agent/self-repair',
    '/v1/agent-runs',
    '/chat/completions',
    '/terminal',
    '/extensions',
    '/api/new-capability',
  ]) {
    expect((await send(path)).status).toBe(403);
  }
  expect(handle).toHaveBeenCalledTimes(1);
});
it('auxiliary web actions stop before authentication or provider transport even with a missing envelope', async () => {
  const fetcher = vi.fn(() => {
    throw Error('network forbidden');
  });
  vi.stubGlobal('fetch', fetcher);

  try {
    const args = {
      context: { isolatedAnthropicQualification: undefined },
      params: {},
      request: new Request('http://fixture.invalid/api/chat', { method: 'POST', body: '{}' }),
    } as unknown as ActionFunctionArgs;

    for (const action of [enhance, llmCall, repair]) {
      expect((await action(args)).status).toBe(403);
    }
    expect((await chat(args)).status).toBe(409);
    expect(fetcher).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

it('keeps a signed-only backend closed when its verification key disappears', async () => {
  const handle = vi.fn(async () => new Response(null));
  const gate = signedQualificationIngress(async () => ({}), handle);
  const request = (headers: HeadersInit) => new Request('http://fixture.invalid/api/chat', { method: 'POST', headers });
  expect((await gate(request({ authorization: 'Bearer vcq1.fixture' }))).status).toBe(503);
  expect((await gate(request({ cookie: 'fixture=ordinary' }))).status).toBe(403);
  expect(handle).not.toHaveBeenCalled();
});
