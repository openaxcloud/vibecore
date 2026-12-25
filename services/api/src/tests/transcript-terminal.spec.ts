import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApiApp, type ApiAppOptions } from '../app.js';
import type { EmailProvider } from '../email.js';
import { transcriptContentHash } from '../transcript-terminal.js';
import { TestApiStore } from './test-api-store.js';

class QuietEmailProvider implements EmailProvider {
  async send() {}
}

const AI_GATEWAY_URL = 'http://ai-gateway.test:3030';

function buildTestApiApp(options: ApiAppOptions = {}) {
  return buildApiApp({ emailProvider: new QuietEmailProvider(), aiGatewayUrl: AI_GATEWAY_URL, ...options });
}

async function registerUser(app: Awaited<ReturnType<typeof buildTestApiApp>>, email: string) {
  const register = await app.inject({
    method: 'POST',
    url: '/auth/register',
    payload: { email, password: 'password123', name: 'AI Tester', organizationName: 'AiOrg' },
  });
  expect(register.statusCode).toBe(201);

  const body = register.json() as { token: string; organization: { id: string } };

  return { token: body.token, organizationId: body.organization.id };
}

async function createConversation(app: Awaited<ReturnType<typeof buildTestApiApp>>, token: string, orgId: string) {
  const project = await app.inject({
    method: 'POST',
    url: `/orgs/${orgId}/projects`,
    headers: { authorization: `Bearer ${token}` },
    payload: { name: 'ai-project' },
  });
  expect(project.statusCode).toBe(201);

  const projectId = (project.json() as { project: { id: string } }).project.id;

  const conversation = await app.inject({
    method: 'POST',
    url: `/projects/${projectId}/ai/conversations`,
    headers: { authorization: `Bearer ${token}` },
    payload: { title: 'Chat' },
  });
  expect(conversation.statusCode).toBe(201);

  const conversationId = (conversation.json() as { conversation: { id: string } }).conversation.id;

  return { projectId, conversationId };
}

describe('persisted terminal receipts', () => {
  beforeEach(() => {
    vi.stubEnv('OAUTH_STATE_SECRET', 'synthetic-terminal-state');
    vi.stubEnv('ENCRYPTION_SECRET', 'synthetic-terminal-encryption');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
  it('restores only the form-bound user row after the queued prompt has been cleared', async () => {
    const store = new TestApiStore();
    const app = await buildTestApiApp({ store });

    try {
      const { token, organizationId } = await registerUser(app, 'first-idea@local.test');
      const { projectId, conversationId } = await createConversation(app, token, organizationId);
      const url = `/projects/${projectId}/ai/conversations/${conversationId}`;
      const headers = { authorization: `Bearer ${token}` };
      const prefix = '[Language: English]\n\n<vibecore_project_brief>Generated</vibecore_project_brief>\n\n';
      const content = prefix + '[Language: English]\n\n<vibecore_project_brief>Literal</vibecore_project_brief>';
      const messages = ['created', 'typed'].map((clientId) => ({ clientId, role: 'user', content }));
      const write = await app.inject({ method: 'PUT', url: url + '/transcript', headers, payload: { messages } });
      expect(write.statusCode).toBe(200);
      const read = async () => (await app.inject({ method: 'GET', url: url + '/messages', headers })).json().messages;
      const ids = write.json().messages.map((m: { id: string }) => m.id);
      const previous = await read();
      expect(previous.every((m: { firstIdeaProvenance?: unknown }) => m.firstIdeaProvenance === undefined)).toBe(true);
      const firstProjectIdea = {
        messageId: 'created',
        offset: prefix.length,
        contentSha256: createHash('sha256').update(`${prefix.length}:${content}`).digest('hex'),
      };
      const bind = async (binding: typeof firstProjectIdea) =>
        app.inject({
          method: 'PUT',
          url: `/projects/${projectId}/ide-state`,
          headers,
          payload: { state: { chat: { firstProjectIdea: binding, pendingPrompt: null, consumedPrompt: null } } },
        });
      expect((await bind(firstProjectIdea)).statusCode).toBe(200);
      const restored = await read();
      expect(restored.find((m: { id: string }) => m.id === ids[0])).toMatchObject({
        firstIdeaProvenance: { ...firstProjectIdea, messageId: ids[0] },
        content,
      });
      expect(restored.find((m: { id: string }) => m.id === ids[1])).not.toHaveProperty('firstIdeaProvenance');
      vi.spyOn(store, 'getFirstProjectIdea').mockRejectedValueOnce(new Error('synthetic read failure'));
      expect(await read()).toEqual(previous);
      expect((await bind({ ...firstProjectIdea, contentSha256: '0'.repeat(64) })).statusCode).toBe(200);
      expect(await read()).toEqual(previous);
    } finally {
      await app.close();
    }
  });

  it('round trips only validated content-bound receipts, preserves equal bytes and rejects stale snapshots', async () => {
    const store = new TestApiStore();
    const app = await buildTestApiApp({ store });

    try {
      const { token, organizationId } = await registerUser(app, 'terminal-fixture@example.test');
      const { projectId, conversationId } = await createConversation(app, token, organizationId);
      const url = `/projects/${projectId}/ai/conversations/${conversationId}`;
      const headers = { authorization: `Bearer ${token}` };

      const receipt = {
        type: 'streamTerminal',
        contentSha256: transcriptContentHash('Complete response'),
        status: 'complete',
        finishReason: 'stop',
        reason: 'finished',
        segments: 1,
        fileActions: 0,
        openActions: 0,
        openArtifacts: 0,
        messageId: 'client-a',
      };
      const put = (content: string, terminalReceipt?: unknown) =>
        app.inject({
          method: 'PUT',
          url: `${url}/transcript`,
          headers,
          payload: { messages: [{ clientId: 'client-a', role: 'assistant', content, terminalReceipt }] },
        });

      const saved = await put('Complete response', { ...receipt, privatePayload: 'must not persist' });
      expect(saved.statusCode).toBe(200);

      const id = saved.json().messages[0].id;
      expect(saved.json().messages[0].terminalReceipt).toEqual({ ...receipt, messageId: id });
      expect(store.aiMessages.get(id)?.terminalReceipt).not.toHaveProperty('receipt.privatePayload');
      expect((await put('Complete response')).statusCode).toBe(200);
      expect((await put('Complete')).json().messages[0].content).toBe('Complete response');

      const read = await app.inject({ method: 'GET', url: `${url}/messages`, headers });
      expect(read.json().messages[0].terminalReceipt.status).toBe('complete');
      expect((await put('Complete response', { ...receipt, status: 'invented' })).statusCode).toBe(400);
      expect((await put('Complete response', { ...receipt, messageId: 'another-turn' })).statusCode).toBe(400);
      expect((await put('Different answer', receipt)).statusCode).toBe(409);
      expect((await put('Complete response extended', receipt)).statusCode).toBe(409);
      expect(
        (await put('Different answer', { ...receipt, contentSha256: transcriptContentHash('Different answer') }))
          .statusCode,
      ).toBe(409);
      expect(
        (
          await put('Complete response', {
            ...receipt,
            status: 'incomplete',
            finishReason: 'length',
            reason: 'output-limit',
          })
        ).statusCode,
      ).toBe(409);
      const preserved = await app.inject({ method: 'GET', url: `${url}/messages`, headers });
      expect(preserved.json().messages[0].terminalReceipt).toEqual({ ...receipt, messageId: id });
      expect((await put('Different answer')).json().messages[0].terminalReceipt).toBeUndefined();
    } finally {
      await app.close();
    }
  });
});

it('requires both the service and the conversation owner context before touching the ledger', async () => {
  vi.stubEnv('VC_QUALIFY_GENERATION_ADMISSION', '1');
  vi.stubEnv('INTERNAL_API_SHARED_SECRET', 'synthetic-admission');
  vi.stubEnv('OAUTH_STATE_SECRET', 'synthetic-terminal-state');
  vi.stubEnv('ENCRYPTION_SECRET', 'synthetic-terminal-encryption');
  const app = await buildTestApiApp({ store: new TestApiStore() });
  try {
    const { token, organizationId } = await registerUser(app, 'owner@example.invalid');
    const { projectId, conversationId } = await createConversation(app, token, organizationId);
    const call = (cid: string, internal: boolean) =>
      app.inject({
        method: 'POST',
        url: `/projects/${projectId}/ai/conversations/${cid}/admission`,
        headers: {
          authorization: `Bearer ${token}`,
          ...(internal ? { 'x-vibecore-internal': 'synthetic-admission' } : {}),
        },
        payload: { replica: crypto.randomUUID(), clientMessageId: 'synthetic-turn', fingerprint: 'a'.repeat(64) },
      });
    expect((await call(conversationId, false)).statusCode).toBe(403);
    expect((await call('missing', true)).statusCode).toBe(404);
    const direct = await app.inject({
      method: 'POST',
      url: `/projects/${projectId}/ai/conversations/${conversationId}/messages`,
      headers: { authorization: `Bearer ${token}` },
      payload: { content: 'Synthetic message' },
    });
    expect(direct.statusCode).toBe(503);
    expect(direct.json().code).toBe('GENERATION_SCOPE_UNCONFIRMED');
    const refused = await call(conversationId, true);
    expect(refused.statusCode).toBe(503);
    expect(refused.json().code).toBe('GENERATION_ADMISSION_UNAVAILABLE');
  } finally {
    await app.close();
    vi.unstubAllEnvs();
  }
});
