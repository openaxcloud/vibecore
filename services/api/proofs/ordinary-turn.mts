import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { buildApiApp } from '../src/app.js';
import { TestApiStore } from '../src/tests/test-api-store.js';
import { PrismaApiStore } from '../src/prisma-store.js';
import { demandeAPersister } from '../../../app/lib/.server/persistance-demande.ts';
import { reponseAPersister, empreinteReponse } from '../../../app/lib/.server/persistance-reponse.ts';
import { projectAiTranscriptMessages } from '../../../app/components/chat/project-ai-transcript-messages.ts';

assert.equal(process.env.NODE_ENV, 'test');
assert.equal(process.env.DATABASE_URL, undefined);
process.env.OAUTH_STATE_SECRET = 'synthetic-terminal-state';
process.env.ENCRYPTION_SECRET = 'synthetic-terminal-encryption';
globalThis.fetch = async () => {
  throw new Error('No outbound fetch');
};
const require = createRequire(import.meta.url);
const paths = [require.resolve('@prisma/dev', { paths: [require.resolve('prisma/package.json')] })];
const dep = (name: string) => require(require.resolve(name, { paths }));
const migration = (name: string) =>
  readFile(new URL('../../../packages/database/prisma/migrations/' + name + '/migration.sql', import.meta.url), 'utf8');

async function openDisk(dir: string, store: TestApiStore, seed?: { id: string; userId: string; projectId: string }) {
  const db = new (dep('@electric-sql/pglite').PGlite)(dir);
  if (seed) {
    const sql = await migration('0001_init');
    for (const table of ['AiConversation', 'AiMessage']) {
      await db.exec(sql.match(new RegExp('CREATE TABLE "' + table + '" [^;]+;'))![0]);
    }
    await db.exec(sql.match(/ALTER TABLE "AiMessage" ADD CONSTRAINT [^;]+;/)![0]);
    await db.exec(await migration('0093_ai_message_terminal_receipt'));
    await db.query('INSERT INTO "AiConversation"(id,"userId","projectId") VALUES ($1,$2,$3)', [
      seed.id,
      seed.userId,
      seed.projectId,
    ]);
  }
  const socket = new (dep('@electric-sql/pglite-socket').PGLiteSocketServer)({
    db,
    host: '127.0.0.1',
    port: 0,
    maxConnections: 1,
  });
  await socket.start();
  process.env.DATABASE_URL = 'postgresql://postgres@' + socket.getServerConn() + '/postgres';
  const disk = new PrismaApiStore();
  store.syncAiTranscriptMessage = disk.syncAiTranscriptMessage.bind(disk);
  store.listAiMessages = disk.listAiMessages.bind(disk);
  return async () => {
    await disk.prisma.$disconnect();
    await socket.stop();
    await db.close();
    delete process.env.DATABASE_URL;
  };
}

for (const withPartial of [false, true])
  for (const mode of ['memory', 'disk']) {
    const store = new TestApiStore();
    const app = await buildApiApp({ store, emailProvider: { async send() {} }, aiGatewayUrl: 'http://127.0.0.1:1' });
    let close: (() => Promise<void>) | undefined;
    try {
      const reg = await app.inject({
        method: 'POST',
        url: '/auth/register',
        payload: {
          email: mode + '@example.test',
          password: 'password123',
          name: 'AI Tester',
          organizationName: 'AiOrg',
        },
      });
      assert.equal(reg.statusCode, 201);
      const { token, organization } = reg.json();
      const headers = { authorization: 'Bearer ' + token };
      const project = await app.inject({
        method: 'POST',
        url: '/orgs/' + organization.id + '/projects',
        headers,
        payload: { name: 'ai-project' },
      });
      assert.equal(project.statusCode, 201);
      const projectId = project.json().project.id;
      const base = '/projects/' + projectId + '/ai/conversations';
      const thread = await app.inject({ method: 'POST', url: base, headers, payload: { title: 'Chat' } });
      assert.equal(thread.statusCode, 201);
      const conversationId = thread.json().conversation.id;
      const dir = await mkdtemp('/tmp/ordinary-turn-');
      if (mode === 'disk') close = await openDisk(dir, store, thread.json().conversation);
      const url = base + '/' + conversationId;
      const put = async (messages: unknown[]) => {
        const res = await app.inject({ method: 'PUT', url: url + '/transcript', headers, payload: { messages } });
        assert.equal(res.statusCode, 200, res.body);
        return res.json().messages;
      };
      const read = async () => {
        const res = await app.inject({ method: 'GET', url: url + '/messages', headers });
        assert.equal(res.statusCode, 200);
        return res.json().messages;
      };
      const q = { id: 'question-1', role: 'user' as const, content: 'Quel jour fictif ?' };
      const a = { id: 'answer-1', role: 'assistant' as const, content: 'Le mardi fictif.' };
      const request = demandeAPersister({ conversationId, messages: [q] });
      assert.ok(request);
      const [first] = await put([{ clientId: request.clientId, role: 'user', content: request.content }]);
      assert.deepEqual(
        (await read()).map((m: { id: string }) => m.id),
        [first.id],
      );
      const partial = { ...a, content: 'Le mardi' };
      let partialId: string | undefined;
      if (withPartial) {
        const [echo, start] = await put(projectAiTranscriptMessages([q, partial]));
        assert.equal(echo.id, first.id);
        partialId = start.id;
      }
      // Client suspended. Only the server writes the completed response.
      const reply = reponseAPersister({ conversationId, clientId: a.id, contenu: a.content, terminalObserved: true });
      assert.ok(reply);
      const terminalReceipt = {
        type: 'streamTerminal',
        messageId: a.id,
        status: 'complete',
        finishReason: 'stop',
        reason: 'finished',
        segments: 1,
        fileActions: 0,
        openActions: 0,
        openArtifacts: 0,
        contentSha256: empreinteReponse(reply.content),
      };
      const [end] = await put([
        { clientId: reply.clientId, role: 'assistant', content: reply.content, terminalReceipt },
      ]);
      if (withPartial) assert.equal(end.id, partialId);
      if (close) {
        await close();
        close = undefined;
        close = await openDisk(dir, store);
      }
      const verify = async () => {
        const rows = await read();
        assert.deepEqual(
          rows.map((m: { id: string; role: string; content: string }) => [m.id, m.role, m.content]),
          [
            [first.id, q.role, q.content],
            [end.id, a.role, a.content],
          ],
        );
        assert.deepEqual(rows[1].terminalReceipt, { ...terminalReceipt, messageId: end.id });
      };
      await verify();
      await put(projectAiTranscriptMessages([q, a]));
      await verify();
      console.log(
        mode,
        withPartial ? 'partial' : 'immediate',
        'PASS: 1 user, 1 complete assistant, stable IDs and receipt after resume and sync',
      );
    } finally {
      await close?.();
      await app.close();
    }
  }
