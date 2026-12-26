import { validateStream } from '@vibecore/security/src/qualification-stream.mjs';
import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { authorizeAgentRun } from './agent-executor.js';

export interface QualificationTransport {
  confirmationDb?: QualificationTransport['db'];
  dedicatedPeer?: string;
  scope?: Readonly<{ account: string; organization: string; project: string; run: string }>;
  db: { query(sql: string, args: unknown[]): Promise<{ rows: unknown[] }> };
  send(wire: string): Promise<Response>;
}

interface QualificationProof {
  permitHash?: string;
  ticket: string;
  wire: string;
  account: string;
  organization: string;
  project: string;
  run: string;
  slot: string;
}
export async function consumeQualificationTicket(db: QualificationTransport['db'], proof: QualificationProof) {
  const digest = (v: string) => createHash('sha256').update(v).digest('hex');
  const consumed = await db.query(
    `UPDATE qualification_envelope e SET ${proof.permitHash ? 'consumed_digest=e.ticket_digest' : 'ticket_digest=NULL'}
        FROM qualification_member m WHERE e.account=m.account AND e.organization=m.organization AND e.project=m.project
        AND e.account=$1 AND e.organization=$2 AND e.project=$3 AND e.run=$4 AND e.pending=$5
        AND ${proof.permitHash ? 'e.permit_hash=$8 AND e.consumed_digest IS NULL AND NOT e.canceled_unsent AND e.permit_expires>now()' : "(to_jsonb(e)->>'permit_hash') IS NULL"} AND e.ticket_digest=$6 AND e.body_digest=$7 AND e.ticket_until>now() AND e.expires>now() RETURNING e.run`,
    [
      proof.account,
      proof.organization,
      proof.project,
      proof.run,
      proof.slot,
      digest(proof.ticket),
      digest(proof.wire),
      ...(proof.permitHash ? [proof.permitHash] : []),
    ],
  );
  return consumed.rows.length === 1;
}

export function confirmedQualificationStream(
  db: QualificationTransport['db'],
  proof: QualificationProof,
  body: ReadableStream<Uint8Array>,
) {
  return validateStream(body, async (input, output) => {
    const result = await db.query(
      `UPDATE qualification_envelope SET pending=NULL,usage_input=$9,usage_output=$10,measured_microusd=$9::int+5*$10::int
      WHERE account=$1 AND organization=$2 AND project=$3 AND run=$4 AND pending=$5 AND permit_hash=$6 AND ticket_digest=$7 AND consumed_digest=$7 AND body_digest=$8 AND measured_microusd IS NULL RETURNING 1`,
      [
        proof.account,
        proof.organization,
        proof.project,
        proof.run,
        proof.slot,
        proof.permitHash,
        createHash('sha256').update(proof.ticket).digest('hex'),
        createHash('sha256').update(proof.wire).digest('hex'),
        input,
        output,
      ],
    );
    if (result.rows.length !== 1) throw Error('QUALIFICATION_TERMINAL_REFUSED');
  });
}

export function registerQualificationMessages(
  app: FastifyInstance,
  transport: QualificationTransport,
  peer?: string,
  executorPeer?: string,
) {
  const ordinary = new Set(['/chat/completions', '/v1/agent-runs', '/v1/agent-runs/stream']);
  app.addHook('preHandler', async (request, reply) => {
    if (!ordinary.has(request.routeOptions.url ?? '')) return;
    const token = request.routeOptions.url === '/chat/completions' ? peer : executorPeer || peer;
    if (
      transport.dedicatedPeer &&
      authorizeAgentRun({ authorizationHeader: request.headers.authorization, expectedToken: transport.dedicatedPeer })
    )
      return reply.code(403).send({ code: 'QUALIFICATION_ROUTE_REFUSED' });
    if (!authorizeAgentRun({ authorizationHeader: request.headers.authorization, expectedToken: token }))
      return reply.code(401).send({ code: 'AI_GATEWAY_UNAUTHORIZED' });
    const scope = request.body as Record<string, unknown> | undefined;
    if (typeof scope?.organizationId !== 'string' || !scope.organizationId) {
      return reply.code(403).send({ code: 'QUALIFICATION_SCOPE_REQUIRED' });
    }
    try {
      const enrolled = await transport.db.query(
        'SELECT 1 FROM qualification_member WHERE organization=$1 OR project=$2 OR account=$3 LIMIT 1',
        [
          scope.organizationId,
          typeof scope.projectId === 'string' ? scope.projectId : null,
          typeof scope.userId === 'string' ? scope.userId : null,
        ],
      );
      if (enrolled.rows.length) return reply.code(403).send({ code: 'QUALIFICATION_ROUTE_REFUSED' });
    } catch {
      return reply.code(503).send({ code: 'QUALIFICATION_UNAVAILABLE' });
    }
  });
  app.post('/internal/qualification/messages', { logLevel: 'silent' }, async (request, reply) => {
    const deny = () => reply.code(403).send({ code: 'QUALIFICATION_ROUTE_REFUSED' });
    const dedicated = transport.dedicatedPeer;
    if (
      !dedicated ||
      !/^vqgw1\.[a-f0-9]{64}$/.test(dedicated) ||
      dedicated === peer?.trim() ||
      dedicated === executorPeer?.trim() ||
      !authorizeAgentRun({ authorizationHeader: request.headers.authorization, expectedToken: dedicated })
    )
      return deny();
    const proof = request.body as Record<string, unknown> | undefined;
    if (
      !proof ||
      typeof proof.ticket !== 'string' ||
      !/^[a-f0-9]{64}$/.test(proof.ticket) ||
      typeof proof.wire !== 'string' ||
      Buffer.byteLength(proof.wire) > 180000 ||
      ![proof.account, proof.organization, proof.project, proof.run, proof.slot].every(
        (v) => typeof v === 'string' && v.length > 0,
      )
    )
      return deny();
    if (
      !transport.scope ||
      !(['account', 'organization', 'project', 'run'] as const).every(
        (key) =>
          typeof transport.scope?.[key] === 'string' &&
          transport.scope[key].length > 0 &&
          transport.scope[key] === proof[key],
      )
    )
      return deny();
    try {
      if (
        proof.permitHash !== undefined &&
        (typeof proof.permitHash !== 'string' || !/^[a-f0-9]{64}$/.test(proof.permitHash) || !transport.confirmationDb)
      )
        return deny();
      if (!(await consumeQualificationTicket(transport.db, proof as unknown as QualificationProof))) return deny();
      const upstream = await transport.send(proof.wire);
      if (
        !upstream.ok ||
        upstream.redirected ||
        !upstream.body ||
        upstream.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !== 'text/event-stream'
      )
        return deny();
      return reply
        .type('text/event-stream')
        .send(
          proof.permitHash
            ? confirmedQualificationStream(
                transport.confirmationDb!,
                proof as unknown as QualificationProof,
                upstream.body,
              )
            : upstream.body,
        );
    } catch {
      return reply.code(503).send({ code: 'QUALIFICATION_UNAVAILABLE' });
    }
  });
}
