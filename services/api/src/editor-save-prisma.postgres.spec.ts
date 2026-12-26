import { randomUUID } from 'node:crypto';
import { type DatabaseClient } from '@vibecore/database';
import JSZip from 'jszip';
import { expect, it } from 'vitest';
import { buildApiApp, runtimeWorkspaceId } from './app.js';
import { PrismaApiStore } from './prisma-store.js';

const ci =
  process.env.GITHUB_ACTIONS === 'true' &&
  process.env.GITHUB_WORKFLOW === 'Production CI' &&
  process.env.GITHUB_JOB === 'ci';

const local = process.env.EDITOR_SAVE_DISPOSABLE_PROOF === '1';

// The CI service and the disposable local proof each have a fixed loopback destination.
it.skipIf(!ci && !local)(
  'returns the row written by the CAS even when another save commits before delivery',
  async () => {
    const url = new URL(process.env.DATABASE_URL!);
    expect(process.env.NODE_ENV).toBe('test');
    expect(url.protocol).toBe('postgresql:');
    expect(url.host).toBe(ci ? '127.0.0.1:55432' : '127.0.0.1:55439');
    expect(url.pathname).toBe(ci ? '/vibecore' : '/editor_save_proof');
    expect(url.search).toBe('');

    const db = new PrismaApiStore();
    const suffix = randomUUID();

    const state = (content: string) => ({
      files: {
        entries: [
          { path: 'editor.txt', content },
          { path: 'other.txt', content: 'keep' },
        ],
      },
    });

    let app: Awaited<ReturnType<typeof buildApiApp>> | undefined;

    try {
      const user = await db.createUser({
        email: `${suffix}@example.test`,
        name: 'Editor fixture',
        passwordHash: 'no-login',
      });

      const org = await db.createOrganization({ name: 'Editor fixture', slug: suffix, ownerUserId: user.id });
      const projectId = (await db.createProject({ organizationId: org.id, name: 'Editor fixture', slug: suffix })).id;
      const a = await db.upsertProjectIdeState({ projectId, state: state('A') });

      let interleaved = false;

      // Execute both writes in the database. Hold only delivery of the first result to the store.
      const interleaving = db.prisma.$extends({
        query: {
          projectIdeState: {
            async $allOperations({ operation, args, query }) {
              const result = await query(args);

              if (!interleaved && (operation === 'updateMany' || operation === 'updateManyAndReturn')) {
                expect(await db.getProjectIdeState(projectId)).toMatchObject({
                  version: a.version + 1,
                  state: state('B'),
                });
                await db.upsertProjectIdeState({ projectId, expectedVersion: a.version + 1, state: state('C') });
                interleaved = true;
              }

              return result;
            },
          },
        },
      });

      const writer = new PrismaApiStore(interleaving as unknown as DatabaseClient);
      const token = randomUUID();
      await db.createSession({ userId: user.id, token, expiresAt: new Date(Date.now() + 60_000) });

      const primary = await db.createWorkspace({ projectId, name: 'Primary', runtimeMode: 'webcontainer' });
      const secondary = await db.createWorkspace({ projectId, name: 'Secondary', runtimeMode: 'webcontainer' });
      app = await buildApiApp({ store: writer, loggerStream: { write: () => undefined } });

      const save = async (sessionId: string, before: string, content: string, sourceVersion: number) => {
        const zip = new JSZip();
        zip.file('editor.txt', content);

        return app!.inject({
          method: 'POST',
          url: `/projects/${projectId}/files/import/zip`,
          headers: { authorization: `Bearer ${token}` },
          payload: {
            editorSessionId: sessionId,
            previousContents: { 'editor.txt': before },
            sourceVersion,
            zipBase64: await zip.generateAsync({ type: 'base64' }),
          },
        });
      };
      expect((await save(secondary.id, 'A', 'wrong scope', a.version)).statusCode).toBe(409);
      expect(interleaved).toBe(false);

      const saved = await save(primary.id, 'A', 'B', a.version);
      expect(saved.statusCode).toBe(200);
      expect(interleaved).toBe(true);
      expect(saved.json().editorSave).toEqual({
        projectId,
        sessionId: primary.id,
        path: 'editor.txt',
        version: a.version + 1,
      });
      expect((await save(primary.id, 'B', 'stale', saved.json().editorSave.version)).statusCode).toBe(409);
      await expect(
        db.upsertProjectIdeState({ projectId, expectedVersion: a.version + 1, state: state('stale') }),
      ).rejects.toMatchObject({ code: 'IDE_STATE_VERSION_CONFLICT' });
      expect(await db.getProjectIdeState(projectId)).toMatchObject({ version: a.version + 2, state: state('C') });

      const personal = await db.createWorkspace({
        id: runtimeWorkspaceId(projectId, user.id),
        projectId,
        name: 'Personal branch',
        runtimeMode: 'webcontainer',
      });

      for (const sessionId of [personal.id, projectId]) {
        expect((await save(sessionId, 'C', 'branch edit', a.version + 2)).statusCode).toBe(409);
      }
      expect(await db.getProjectIdeState(projectId)).toMatchObject({ version: a.version + 2, state: state('C') });
    } finally {
      await app?.close();
      await db.prisma.$disconnect();
    }
  },
);
