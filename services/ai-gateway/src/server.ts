import { buildAiGatewayApp } from './app.js';
import { closeGatewayProviderPool } from './gateway.js';

const { qualificationConfig } = await import('@vibecore/security');
const config = await qualificationConfig('gateway');
async function qualified(c: NonNullable<typeof config>) {
  try {
    const { default: pg } = await import('pg');
    const { buildQualificationGateway } = await import('./qualification-gateway.js');
    const { registerQualificationMessages } = await import('./qualification-messages.js');
    const dedicatedPeer = await c.read('gateway-token');
    if (
      !/^vqgw1\.[a-f0-9]{64}$/.test(dedicatedPeer) ||
      process.env.AI_GATEWAY_SHARED_SECRET ||
      process.env.ECODE_SUBAGENT_EXECUTOR_TOKEN
    )
      throw new Error();
    const apiKey = await c.read('provider-token');
    if (dedicatedPeer === apiKey || process.env.ANTHROPIC_API_KEY) throw new Error();
    const pool = new pg.Pool({ connectionString: c.dsn, max: 2, connectionTimeoutMillis: 3000 });
    pool.on('error', () => {});
    const app = buildQualificationGateway();
    const verify = async () => {
      await c.verify();
      if (
        (await c.read('gateway-token')) !== dedicatedPeer ||
        (await c.read('provider-token')) !== apiKey ||
        (await c.read('registry-dsn')) !== c.dsn
      )
        throw new Error();
    };
    registerQualificationMessages(app, {
      scope: c.scope,
      dedicatedPeer,
      db: {
        query: async (sql, args) => {
          await verify();
          return pool.query(sql, args);
        },
      },
      send: async (wire) => {
        await verify();
        return fetch('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(120000),
          headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
          body: wire,
        });
      },
    });
    app.addHook('onClose', async () => pool.end());
    return app;
  } catch {
    throw Object.assign(new Error(), { code: 'QUALIFICATION_CONFIGURATION_REFUSED' });
  }
}
const app = config ? await qualified(config) : await buildAiGatewayApp();
const port = config ? 3190 : Number(process.env.AI_GATEWAY_PORT ?? 3030);
if (!config && port === 3190) throw Object.assign(new Error(), { code: 'QUALIFICATION_PORT_RESERVED' });

/*
 * Process-level safety nets. Streaming code paths spawn fire-and-forget lane
 * tasks and background fetches; a stray rejection or a synchronous throw outside
 * a request handler would otherwise terminate the pod with no structured log
 * (Node prints to stderr and, for unhandledRejection, may exit). Log them with
 * the app logger so incidents are diagnosable. We deliberately do NOT exit on an
 * unhandledRejection (keep serving healthy traffic); an uncaughtException leaves
 * the process in an undefined state, so we log then exit non-zero for k8s to
 * restart the pod cleanly.
 */
process.on('unhandledRejection', (reason) => {
  app.log.error({ err: reason }, 'ai-gateway unhandledRejection');
});

process.on('uncaughtException', (error) => {
  app.log.error({ err: error }, 'ai-gateway uncaughtException — exiting for restart');
  void app
    .close()
    .catch(() => undefined)
    .finally(() => process.exit(1));
});

/*
 * Graceful shutdown: on SIGTERM/SIGINT (k8s pod termination) close Fastify so its
 * onClose hooks run (Redis rate-limiter teardown) and in-flight requests drain
 * before exit, instead of being hard-killed.
 */
let closing = false;
function shutdown() {
  if (closing) return;
  closing = true;
  void app.close()
    .then(async () => {
      if (!config) await closeGatewayProviderPool();
    })
    .then(() => process.exit(0))
    .catch((error: unknown) => {
      app.log.error({ err: error }, 'ai-gateway shutdown error');
      process.exit(1);
    });
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

await app.listen({ host: config ? '127.0.0.1' : '0.0.0.0', port });
