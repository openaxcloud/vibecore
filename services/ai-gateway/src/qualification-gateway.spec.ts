import { describe, expect, it } from 'vitest';
import { buildQualificationGateway } from './qualification-gateway.js';

describe('dedicated qualification gateway listener', () => {
  it('always denies direct dispatch, including after restart with no configuration', async () => {
    for (let boot = 0; boot < 2; boot++) {
      const app = buildQualificationGateway();
      try {
        expect((await app.inject('/health')).statusCode).toBe(200);
        for (const url of ['/chat/completions', '/v1/agent-runs', '/v1/agent-runs/stream']) {
          for (const payload of [{}, { organizationId: 'other', actorId: 'other', projectId: 'other' }]) {
            expect((await app.inject({ method: 'POST', url, payload })).statusCode).toBe(403);
          }
        }
        expect((await app.inject('/providers/health')).statusCode).toBe(403);
      } finally {
        await app.close();
      }
    }
  });
});

it('preserves an authenticated ordinary organization and stops dispatch when membership is unavailable', async () => {
  const { buildAiGatewayApp } = await import('./app.js');
  const { randomBytes } = await import('node:crypto');
  const peer = randomBytes(32).toString('hex');
  let online = true,
    calls = 0;
  const app = await buildAiGatewayApp({
    env: { AI_GATEWAY_REQUIRE_AUTH: 'true', AI_GATEWAY_SHARED_SECRET: peer },
    logger: false,
    agentRunPersistence: null,
    gateway: {
      complete: async () => {
        calls++;
        return { content: 'ok' };
      },
    } as unknown as import('./gateway.js').AiGateway,
    qualification: {
      db: {
        query: async () => {
          if (!online) throw Error();
          return { rows: [] };
        },
      },
      send: async () => {
        throw Error();
      },
    },
  });
  const ordinary = () =>
    app.inject({
      method: 'POST',
      url: '/chat/completions',
      headers: { authorization: 'Bearer ' + peer },
      payload: { organizationId: 'ordinary', messages: [{ role: 'user', content: 'fixture' }] },
    });
  try {
    expect((await ordinary()).statusCode).toBe(200);
    online = false;
    expect((await ordinary()).statusCode).toBe(503);
    expect(calls).toBe(1);
  } finally {
    await app.close();
  }
});
