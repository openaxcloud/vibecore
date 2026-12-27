/**
 * @vitest-environment node
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const streamTextMock = vi.fn();

vi.mock('~/lib/.server/llm/stream-text', () => ({
  streamText: streamTextMock,
}));

vi.mock('~/lib/.server/require-session', () => ({
  requireWebSession: vi.fn(),
}));

async function loadAction() {
  const mod = await import('./api.enhancer');
  return mod.action;
}

function makeStreamTextResult(parts: object[] = []) {
  return {
    fullStream: new ReadableStream<object>({
      start(controller) {
        for (const part of parts) {
          controller.enqueue(part);
        }

        controller.close();
      },
    }),
    textStream: new ReadableStream<string>({
      start(controller) {
        for (const part of parts) {
          if ('textDelta' in part) {
            controller.enqueue(String(part.textDelta));
          }
        }

        controller.close();
      },
    }),
  };
}

function makeRequest(init: { method?: string; body?: string; cookie?: string } = {}): Request {
  return new Request('https://test.local/api/enhancer', {
    method: init.method ?? 'POST',
    headers: {
      'content-type': 'application/json',
      ...(init.cookie ? { cookie: init.cookie } : {}),
    },
    body: init.body,
  });
}

function actionArgs(request: Request) {
  return { request, context: { cloudflare: { env: {} } }, params: {} } as any;
}

function validBody() {
  return JSON.stringify({ message: 'make a todo app', model: 'gpt-4o', provider: { name: 'OpenAI' } });
}

describe('POST /api/enhancer', () => {
  beforeEach(() => {
    streamTextMock.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('delivers only editable UTF-8 prompt text over HTTP', async () => {
    const piece = 'Résumé 📚 ';
    const text = piece.repeat(512);
    streamTextMock.mockResolvedValueOnce(
      makeStreamTextResult([
        { type: 'reasoning', textDelta: 'synthetic-internal' },
        ...Array.from({ length: 512 }, () => ({ type: 'text-delta', textDelta: piece })),
        { type: 'finish', finishReason: 'stop' },
      ]),
    );

    const action = await loadAction();
    const response = await action(actionArgs(makeRequest({ body: validBody() })));

    expect(await response.text()).toBe(text);
    expect(response.headers.get('content-type')).toMatch(/^text\/plain/);
  });

  it.each([
    [{ type: 'error', error: new Error('synthetic-private') }],
    [{ type: 'finish', finishReason: 'length' }],
    [],
  ])('rejects a partial rewrite without returning provider details', async (...tail) => {
    const action = await loadAction();

    for (const [language, message] of [
      ['en', 'The rewrite was interrupted. Your text is unchanged.'],
      ['fr', 'La reformulation a été interrompue. Votre texte reste inchangé.'],
    ]) {
      streamTextMock.mockResolvedValueOnce(
        makeStreamTextResult([{ type: 'text-delta', textDelta: 'partial' }, ...tail]),
      );

      const request = makeRequest({ body: validBody() });
      request.headers.set('accept-language', language);

      const response = await action(actionArgs(request));
      const body = response.text();
      await expect(body).rejects.toThrow(message);
      await expect(body).rejects.toMatchObject({ code: 'PROMPT_ENHANCEMENT_INCOMPLETE', message });
    }
  });

  it.each([401, 503])('keeps the draft outside generation when session validation returns %i', async (status) => {
    const { requireWebSession } = await import('~/lib/.server/require-session');
    vi.mocked(requireWebSession).mockRejectedValueOnce(new Response(null, { status }));

    const action = await loadAction();

    await expect(action(actionArgs(makeRequest({ body: validBody() })))).rejects.toMatchObject({ status });
    expect(streamTextMock).not.toHaveBeenCalled();
  });

  it('forwards request.signal as abortSignal so a client disconnect cancels the upstream provider', async () => {
    streamTextMock.mockResolvedValueOnce(makeStreamTextResult());

    const action = await loadAction();
    const request = makeRequest({ body: validBody() });

    const response = await action(actionArgs(request));

    expect(response.status).toBe(200);
    expect(streamTextMock).toHaveBeenCalledTimes(1);

    const call = streamTextMock.mock.calls[0][0];

    /*
     * The abort signal must be the *same* signal the client connection carries.
     * Without it, closing the tab mid-enhance only aborts the HTTP read while
     * the LLM provider keeps generating and billing tokens server-side.
     */
    expect(call.abortSignal).toBe(request.signal);
    expect(call.abortSignal).toBeInstanceOf(AbortSignal);
  });
});
