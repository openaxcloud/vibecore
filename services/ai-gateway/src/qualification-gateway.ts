import Fastify from 'fastify';

// Dedicated listener only. Authorized model traffic uses the enveloped web SDK.
export function buildQualificationGateway() {
  const app = Fastify({ logger: false });
  app.get('/health', async () => ({ status: 'ok' }));
  app.setNotFoundHandler((_request, reply) => reply.code(403).send({ code: 'QUALIFICATION_ROUTE_REFUSED' }));
  return app;
}
