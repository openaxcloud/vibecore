import { type ActionFunctionArgs } from 'react-router';
import { streamText } from '~/lib/.server/llm/stream-text';
import { isQualificationContext, qualificationDenied } from '~/lib/.server/qualification-ingress';
import { requireWebSession } from '~/lib/.server/require-session';
import { getApiKeysFromCookie, getProviderSettingsFromCookie } from '~/lib/api/cookies';
import { getApiRuntimeRoutesCopy } from '~/lib/i18n/catalogs/api-runtime-routes';
import { localeResponseHeaders, resolveRequestLocale } from '~/lib/i18n/request-locale';
import type { ProviderInfo } from '~/types/model';
import { createScopedLogger } from '~/utils/logger';
import { stripIndents } from '~/utils/stripIndent';

export async function action(args: ActionFunctionArgs) {
  if (isQualificationContext(args.context)) {
    return qualificationDenied();
  }

  return enhancerAction(args);
}

const logger = createScopedLogger('api.enhancher');

async function enhancerAction({ context, request }: ActionFunctionArgs) {
  const localeResolution = resolveRequestLocale(request);
  const copy = getApiRuntimeRoutesCopy(localeResolution.language);

  const responseHeaders = (initial?: HeadersInit) => {
    const headers = localeResponseHeaders(request, localeResolution);

    new Headers(initial).forEach((value, key) => headers.set(key, value));

    return headers;
  };

  // Gate the platform's managed provider keys behind a valid session.
  try {
    await requireWebSession(request);
  } catch (error) {
    if (error instanceof Response) {
      logger.warn(`Prompt enhancer session validation failed with status ${error.status}`);

      const message =
        error.status === 503
          ? copy['apiRuntime.generic.authenticationUnavailable']
          : copy['apiRuntime.generic.authenticationRequired'];

      throw new Response(message, {
        status: error.status,
        headers: responseHeaders({ 'Content-Type': 'text/plain; charset=utf-8' }),
      });
    }

    throw error;
  }

  let body: {
    message: string;
    model: string;
    provider: ProviderInfo;
    apiKeys?: Record<string, string>;
  };

  try {
    body = await request.json();
  } catch {
    throw new Response(copy['apiRuntime.generic.invalidJson'], {
      status: 400,
      headers: responseHeaders({ 'Content-Type': 'text/plain; charset=utf-8' }),
    });
  }

  const { message, model, provider } = body;

  // validate 'model' and 'provider' fields
  if (!model || typeof model !== 'string') {
    throw new Response(copy['apiRuntime.generic.invalidModel'], {
      status: 400,
      headers: responseHeaders({ 'Content-Type': 'text/plain; charset=utf-8' }),
    });
  }

  /*
   * `provider` may be absent or not an object; reading provider.name on a
   * non-object would throw a TypeError before validation, escaping as a 500.
   */
  if (!provider || typeof provider !== 'object') {
    throw new Response(copy['apiRuntime.generic.invalidProvider'], {
      status: 400,
      headers: responseHeaders({ 'Content-Type': 'text/plain; charset=utf-8' }),
    });
  }

  const { name: providerName } = provider;

  if (!providerName || typeof providerName !== 'string') {
    throw new Response(copy['apiRuntime.generic.invalidProvider'], {
      status: 400,
      headers: responseHeaders({ 'Content-Type': 'text/plain; charset=utf-8' }),
    });
  }

  const cookieHeader = request.headers.get('Cookie');

  let apiKeys: Record<string, string>;
  let providerSettings: Record<string, any>;

  try {
    apiKeys = getApiKeysFromCookie(cookieHeader);
    providerSettings = getProviderSettingsFromCookie(cookieHeader);
  } catch {
    /*
     * Malformed apiKeys/providers cookie — JSON.parse inside the helpers would
     * otherwise throw here, before the try block below, as an unhandled 500.
     */
    apiKeys = {};
    providerSettings = {};
  }

  try {
    const result = await streamText({
      messages: [
        {
          role: 'user',
          content:
            `[Model: ${model}]\n\n[Provider: ${providerName}]\n\n` +
            stripIndents`
            You are a professional prompt engineer specializing in crafting precise, effective prompts.
            Your task is to enhance prompts by making them more specific, actionable, and effective.

            I want you to improve the user prompt that is wrapped in \`<original_prompt>\` tags.

            For valid prompts:
            - Make instructions explicit and unambiguous
            - Add relevant context and constraints
            - Remove redundant information
            - Maintain the core intent
            - Ensure the prompt is self-contained
            - Use professional language

            For invalid or unclear prompts:
            - Respond with clear, professional guidance
            - Keep responses concise and actionable
            - Maintain a helpful, constructive tone
            - Focus on what the user should provide
            - Use a standard template for consistency

            IMPORTANT: Your response must ONLY contain the enhanced prompt text.
            Do not include any explanations, metadata, or wrapper tags.
            Write the enhanced prompt in ${localeResolution.language === 'fr' ? 'French' : 'English'}.

            <original_prompt>
              ${message}
            </original_prompt>
          `,
        },
      ],
      env: context.cloudflare?.env as any,
      apiKeys,
      providerSettings,

      /*
       * Thread the request's abort signal into the generation so that when the
       * browser disconnects mid-enhance (tab close / navigation), the upstream
       * LLM provider stops generating instead of running the completion to
       * completion and billing tokens against the platform's managed key.
       */
      abortSignal: request.signal,
      options: {
        system:
          'You are a senior software principal architect, you should help the user analyse the user query and enrich it with the necessary context and constraints to make it more specific, actionable, and effective. You should also ensure that the prompt is self-contained and uses professional language. Your response should ONLY contain the enhanced prompt text. Do not include any explanations, metadata, or wrapper tags.',

        /*
         * onError: (event) => {
         *   throw new Response(null, {
         *     status: 500,
         *     statusText: 'Internal Server Error',
         *   });
         * }
         */
      },
    });

    // The editor consumes UTF-8 bytes and restores the draft on a failed read.
    const incomplete = () =>
      Object.assign(new Error(copy['apiRuntime.enhancer.incomplete']), { code: 'PROMPT_ENHANCEMENT_INCOMPLETE' });

    let finished = false;

    const body = result.fullStream
      .pipeThrough(
        new TransformStream({
          transform(part, controller) {
            if (part.type === 'error' || (part.type === 'finish' && part.finishReason !== 'stop')) {
              throw incomplete();
            }

            if (part.type === 'text-delta') {
              controller.enqueue(part.textDelta);
            } else if (part.type === 'finish') {
              finished = true;
            }
          },
          flush() {
            if (!finished) {
              throw incomplete();
            }
          },
        }),
      )
      .pipeThrough(new TextEncoderStream());

    return new Response(body, {
      status: 200,
      headers: {
        ...Object.fromEntries(
          responseHeaders({
            'Content-Type': 'text/plain; charset=utf-8',
            Connection: 'keep-alive',
            'Cache-Control': 'no-cache',
          }),
        ),
      },
    });
  } catch (error: unknown) {
    logger.error('Prompt enhancer request failed');

    if (error instanceof Error && error.message?.includes('API key')) {
      throw new Response(copy['apiRuntime.generic.invalidApiKey'], {
        status: 401,
        headers: responseHeaders({ 'Content-Type': 'text/plain; charset=utf-8' }),
      });
    }

    throw new Response(copy['apiRuntime.generic.requestFailed'], {
      status: 500,
      headers: responseHeaders({ 'Content-Type': 'text/plain; charset=utf-8' }),
    });
  }
}
