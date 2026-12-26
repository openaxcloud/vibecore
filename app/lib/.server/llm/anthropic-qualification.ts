import type { CaptiveQualificationWallet, WalletScope } from '../../../../services/api/src/qualification-wallet';
// A server-owned, isolated qualification harness. No environment key lookup or default HTTP transport.
import { createHash, randomBytes } from 'node:crypto';
import { createAnthropic } from '@ai-sdk/anthropic';
import { CATALOGUE_INTEGRE } from '@vibecore/billing/src/catalogue-integre';
import { jwtVerify, type KeyLike } from 'jose';

const model = 'claude-haiku-4-5-20251001';
const contextTokens = 200_000;
const outputTokens = 8192;

// Micro-USD per token, standard direct API, US/default routing. December 25, 2026 review.
const reserve = contextTokens + 5 * outputTokens;

interface Sql {
  query(sql: string, args: unknown[]): Promise<{ rows: unknown[] }>;
}
export interface Qualification {
  account: string;
  organization: string;
  project: string;
  run: string;
  db: Sql;

  captiveWallet?: CaptiveQualificationWallet;
  dedicatedSession?: { verificationKey: KeyLike; boundSend?: boolean };

  dispatch(proof: {
    account: string;
    organization: string;
    project: string;
    run: string;
    slot: string;
    ticket: string;
    wire: string;
  }): Promise<Response>;
}

function check(value: unknown): asserts value {
  if (!value) {
    throw Error('Qualification stopped');
  }
}

export async function verifyDedicatedSession(request: Request, q: Qualification) {
  const authorization = request.headers.get('authorization') ?? '';
  const match = /^Bearer vcq1\.([A-Za-z0-9_.-]+)$/.exec(authorization);
  check(match && q.dedicatedSession?.verificationKey && !request.headers.has('cookie'));

  const { payload } = await jwtVerify(match[1], q.dedicatedSession.verificationKey, {
    issuer: 'vibecore-qualification',
    audience: q.captiveWallet
      ? 'vibecore-qualification-captive-wallet'
      : q.dedicatedSession.boundSend
        ? 'vibecore-qualification-one-send'
        : 'vibecore-qualification-chat',
    algorithms: ['EdDSA'],
    typ: 'vc-qualification+jwt',
    requiredClaims: ['exp', 'iat', 'sub'],
    maxTokenAge: 120,
  });
  check(
    payload.sub === q.account &&
      payload.organization === q.organization &&
      payload.project === q.project &&
      payload.run === q.run,
  );

  if (q.dedicatedSession.boundSend) {
    check(
      request.method === 'POST' &&
        new URL(request.url).pathname === '/api/chat' &&
        !new URL(request.url).search &&
        payload.route === '/internal/qualification/chat' &&
        typeof payload.jti === 'string' &&
        typeof payload.sid === 'string' &&
        /^[a-f0-9]{64}$/.test(payload.sid),
    );
  }
  if (q.dedicatedSession.boundSend && !q.captiveWallet) check(process.env.BILLING_CREDITS_ENABLED === 'false');
  let walletScope: WalletScope | undefined;
  if (q.captiveWallet) {
    check(
      process.env.NODE_ENV === 'test' &&
        process.env.BILLING_CREDITS_ENABLED === 'true' &&
        q.dedicatedSession.boundSend &&
        q.captiveWallet.margin === payload.margin,
    );
    walletScope = {
      actor: q.account,
      organization: q.organization,
      project: q.project,
      run: q.run,
      route: '/internal/qualification/chat',
      sessionHash: payload.sid as string,
      permitHash: createHash('sha256').update(match[1]).digest('hex'),
    };
    check(await q.captiveWallet.ready(walletScope));
    const linked = await q.db.query(
      `SELECT 1 FROM qualification_envelope WHERE account=$1 AND organization=$2 AND project=$3 AND run=$4
       AND permit_hash=$5 AND permit_expires>now() AND expires>now() AND NOT canceled_unsent AND max_calls=1
       AND tariff='haiku45-standard-usd-v1' AND committed=0 AND cardinality(calls)=0 AND pending IS NULL`,
      [q.account, q.organization, q.project, q.run, walletScope.permitHash],
    );
    check(linked.rows.length === 1);
  }
  return {
    account: q.account,
    organization: q.organization,
    project: q.project,
    audience: 'qualification',
    walletScope,
    permitHash: q.dedicatedSession.boundSend ? createHash('sha256').update(match[1]).digest('hex') : undefined,
  };
}

function fields(object: unknown, allowed: string[]): asserts object is Record<string, unknown> {
  check(
    object &&
      typeof object === 'object' &&
      !Array.isArray(object) &&
      Object.keys(object).every((key) => allowed.includes(key)),
  );
}

export async function qualificationExecution(
  request: Request,
  q: Qualification,
  permitHash?: string,
  walletScope?: WalletScope,
) {
  const bound = q.dedicatedSession?.boundSend === true;
  if (bound) check(permitHash && /^[a-f0-9]{64}$/.test(permitHash));
  const price = CATALOGUE_INTEGRE.find((entry) => entry.mode === 'lite')?.modeles.find(
    (entry) => entry.provider === 'anthropic' && entry.model === 'claude-haiku-4-5' && !entry.serviceTier,
  );
  check(price?.costInCentsPerM === 100 && price.costOutCentsPerM === 500);

  const body = (await request.clone().json()) as Record<string, unknown>;
  check(
    body.projectId === q.project &&
      typeof body.clientMessageId === 'string' &&
      /^[a-zA-Z0-9_-]{1,96}$/.test(body.clientMessageId),
  );

  const turn = body.clientMessageId;
  check(Array.isArray(body.messages) && body.messages.length > 0);

  for (const message of body.messages) {
    check(['assistant', 'user'].includes(message.role) && typeof message.content === 'string');
    check(!message.experimental_attachments?.length && !message.toolInvocations?.length);

    if (message.parts !== undefined) {
      check(Array.isArray(message.parts) && message.parts.every((p: { type?: string }) => p?.type === 'text'));
    }

    if (message.role === 'user') {
      const declaredModel = /^\[Model: ([^\]]+)\]/m.exec(message.content)?.[1];
      const declaredProvider = /^\[Provider: ([^\]]+)\]/m.exec(message.content)?.[1];
      check(!declaredModel || ['auto', model, 'claude-haiku-4-5'].includes(declaredModel));
      check(!declaredProvider || declaredProvider === 'Anthropic');
    }
  }

  for (const name of ['tools', 'explicitModelChoice', 'planFirstEnabled', 'planApproved']) {
    check(!body[name]);
  }
  check(!body.enabledMcpServers || (Array.isArray(body.enabledMcpServers) && !body.enabledMcpServers.length));

  const power = body.agentPower as
    | { buildTier?: string; extendedThinking?: boolean; highPowerModel?: boolean; turboMode?: boolean }
    | undefined;
  check(power?.buildTier === 'lite' && !power.extendedThinking && !power.highPowerModel && !power.turboMode);

  let nextSegment = 0;

  const client = createAnthropic({
    apiKey: 'synthetic-captive-only',
    fetch: async (url, init) => {
      const segment = nextSegment++;
      check(segment <= 8);

      const key = turn + ':' + segment;
      check(
        url === 'https://api.anthropic.com/v1/messages' && init?.method === 'POST' && typeof init.body === 'string',
      );

      const headers = new Headers(init.headers);
      check(!headers.has('anthropic-beta'));

      const wire = JSON.parse(init.body);
      fields(wire, ['model', 'max_tokens', 'messages', 'temperature', 'stream', 'system']);
      check(
        new TextEncoder().encode(init.body).length <= 180000 &&
          wire.stream === true &&
          wire.model === model &&
          wire.max_tokens === outputTokens &&
          Array.isArray(wire.messages),
      );

      if (wire.system !== undefined) {
        check(Array.isArray(wire.system));

        for (const block of wire.system) {
          fields(block, ['type', 'text']);
          check(block.type === 'text' && typeof block.text === 'string');
        }
      }

      for (const msg of wire.messages) {
        fields(msg, ['role', 'content']);
        check((msg.role === 'user' || msg.role === 'assistant') && Array.isArray(msg.content));

        for (const block of msg.content) {
          fields(block, ['type', 'text']);
          check(block.type === 'text' && typeof block.text === 'string');
        }
      }

      const ticket = randomBytes(32).toString('hex');
      const digest = (value: string) => createHash('sha256').update(value).digest('hex');

      const args = [
        q.account,
        q.project,
        q.run,
        key,
        turn,
        reserve,
        segment,
        q.organization,
        digest(ticket),
        digest(init.body),
      ];
      if (bound) args.push(permitHash!);
      if (q.captiveWallet)
        check(
          process.env.NODE_ENV === 'test' &&
            process.env.BILLING_CREDITS_ENABLED === 'true' &&
            walletScope &&
            (await q.captiveWallet.arm(walletScope)),
        );
      const claim = await q.db.query(
        `UPDATE qualification_envelope SET pending=$4, ticket_digest=$9, body_digest=$10, ticket_until=
          ${bound ? "least(permit_expires, now()+interval '30 seconds')" : "now()+interval '30 seconds'"},
          committed=committed+$6::bigint, calls=array_append(calls,$4),
          turns=CASE WHEN $5=ANY(turns) THEN turns ELSE array_append(turns,$5) END
          WHERE account=$1 AND project=$2 AND run=$3 AND organization=$8 AND cardinality(calls)<max_calls AND expires>now() AND tariff='haiku45-standard-usd-v1'
          AND EXISTS (SELECT 1 FROM qualification_member WHERE account=$1 AND organization=$8 AND project=$2)
          ${bound ? 'AND max_calls=1 AND $7::int=0 AND permit_hash=$11 AND permit_expires>now() AND NOT canceled_unsent' : "AND (to_jsonb(qualification_envelope)->>'permit_hash') IS NULL"}
          AND pending IS NULL AND NOT ($4=ANY(calls)) AND cap-committed >= $6::bigint
          AND (($7::int=0 AND NOT ($5=ANY(turns)) AND cardinality(turns)<2)
            OR ($7::int BETWEEN 1 AND 8 AND ($5 || ':' || ($7::int-1)::text)=ANY(calls)))
          RETURNING 1`,
        args,
      );
      check(claim.rows.length === 1);

      const response = await q.dispatch({
        account: q.account,
        organization: q.organization,
        project: q.project,
        run: q.run,
        slot: key,
        ticket,
        wire: init.body,
      });
      check(response.ok && !response.redirected);
      check(
        response.body &&
          response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() === 'text/event-stream',
      );

      return new Response(
        validateStream(response.body, async (input, output) => {
          const r = await q.db.query(
            `UPDATE qualification_envelope SET pending=NULL ${bound ? ', usage_input=$7, usage_output=$8, measured_microusd=$7::int + 5*$8::int' : ''} WHERE account=$1 AND project=$2 AND run=$3 AND pending=$4 AND organization=$5 AND ticket_digest IS NULL ${bound ? 'AND permit_hash=$6 AND measured_microusd IS NULL' : ''} RETURNING 1`,
            [q.account, q.project, q.run, key, q.organization, ...(bound ? [permitHash, input, output] : [])],
          );
          check(r.rows.length === 1);
          if (q.captiveWallet) {
            check(walletScope);
            await q.captiveWallet.settle(walletScope);
          }
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
  });

  return {
    settledByCaptiveWallet: Boolean(walletScope && q.captiveWallet),
    checkBoundQuota: bound
      ? async () => {
          const result = await q.db.query(
            'SELECT 1 FROM qualification_envelope WHERE account=$1 AND organization=$2 AND project=$3 AND run=$4 AND permit_hash=$5 AND permit_expires>now() AND NOT canceled_unsent AND cardinality(calls)=0',
            [q.account, q.organization, q.project, q.run, permitHash],
          );
          check(result.rows.length === 1);
          return { ok: true } as const;
        }
      : undefined,
    qualificationModel: client(model),
    permit: { model, maxInputTokens: contextTokens, maxOutputTokens: outputTokens },
  };
}

// Forward complete SSE frames progressively. Hold the final frame until clean EOF and durable settlement.
function validateStream(source: ReadableStream<Uint8Array>, settle: (input: number, output: number) => Promise<void>) {
  let buffer = '',
    started = false,
    input = 0,
    output = 0,
    initialOutput = 0,
    finalUsage = false,
    stop = '';

  const decoder = new TextDecoder('utf-8', { fatal: true }),
    encoder = new TextEncoder();

  function tokens(value: unknown, max: number): asserts value is number {
    check(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= max);
  }

  return source.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        buffer += decoder.decode(chunk, { stream: true });

        let boundary;

        while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
          const frame = buffer.slice(0, boundary.index);
          buffer = buffer.slice(boundary.index + boundary[0].length);
          check(frame.length < 524288 && !stop);

          const lines = frame.split(/\r?\n/);
          const data = lines.filter((l) => l.startsWith('data:'));
          check(data.length === 1);

          const event = JSON.parse(data[0].slice(5));
          check(lines.every((l) => l.startsWith('data:') || l === 'event: ' + event.type));

          if (event.type === 'message_start') {
            check(!started && event.message.model === model);

            const usage = event.message.usage;
            fields(usage, ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens']);
            tokens(usage.input_tokens, contextTokens);
            tokens(usage.output_tokens, outputTokens);
            check((usage.cache_read_input_tokens ?? 0) === 0 && (usage.cache_creation_input_tokens ?? 0) === 0);
            input = usage.input_tokens;
            initialOutput = usage.output_tokens;
            started = true;
          } else if (event.type === 'message_delta') {
            check(started && !finalUsage && ['end_turn', 'max_tokens'].includes(event.delta.stop_reason));
            fields(event.usage, ['output_tokens']);
            tokens(event.usage.output_tokens, outputTokens);
            check(event.usage.output_tokens >= initialOutput);
            output = event.usage.output_tokens;
            finalUsage = true;
          } else if (event.type === 'message_stop') {
            check(finalUsage);
            stop = frame;
            continue;
          } else if (event.type !== 'ping') {
            check(
              started &&
                !finalUsage &&
                ['content_block_start', 'content_block_delta', 'content_block_stop'].includes(event.type),
            );

            if (event.type === 'content_block_start') {
              check(event.content_block.type === 'text');
            }

            if (event.type === 'content_block_delta') {
              check(event.delta.type === 'text_delta');
            }
          }

          controller.enqueue(encoder.encode(frame + '\n\n'));
        }
        check(buffer.length < 524288);
      },
      async flush(controller) {
        check(!decoder.decode() && !buffer.trim() && stop);
        await settle(input, output);
        controller.enqueue(encoder.encode(stop + '\n\n'));
      },
    }),
  );
}
export type QualificationExecution = Awaited<ReturnType<typeof qualificationExecution>>;
