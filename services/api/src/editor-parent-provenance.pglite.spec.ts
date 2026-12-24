import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hashPassword } from '@vibecore/auth';
import { expect, it, vi } from 'vitest';
import { buildApiApp } from './app.js';
import { PrismaApiStore } from './prisma-store.js';
import { archiveFiles, filesFromZipBase64 } from './project-storage.js';
import {
  commitVerifiedEditorGeneration,
  readWorkspaceGeneration,
  readGitGenerationModes,
  saveGitGeneration,
} from './saved-generation.js';
import { TestApiStore } from './tests/test-api-store.js';

it.skipIf(process.env.VERIFIED_EDITOR_PGLITE !== '1').each(['intact', 'lost', 'sibling edits'] as const)(
  'verifies the Git mode policy across export, save and worker with %s retained table',
  async (retention) => {
    expect(process.env.DATABASE_URL).toBe('postgresql://postgres@127.0.0.1:55439/skills_proof');
    expect(process.env.NODE_ENV).toBe('test');

    const store = new PrismaApiStore();
    const db = store.prisma;
    const suffix = randomUUID();

    const checkout = await mkdtemp(join(tmpdir(), 'verified-editor-'));

    let owner: string | undefined;
    let org: string | undefined;
    let secondUser: string | undefined;

    try {
      owner = (
        await store.createUser({
          email: suffix + '@example.invalid',
          name: 'fixture',
          passwordHash: hashPassword(suffix),
        })
      ).id;
      org = (await store.createOrganization({ name: 'fixture', slug: suffix, ownerUserId: owner })).id;

      const projectId = (await store.createProject({ organizationId: org, name: 'fixture', slug: suffix })).id;
      const ws = await store.createWorkspace({ projectId, name: 'primary', runtimeMode: 'local' });
      const scope = { projectId, workspaceId: ws.id };

      const entries = [
        { path: 'app.txt', content: 'A' },
        { path: 'data.bin', content: 'AP8=', encoding: 'base64' },
      ];

      if (retention === 'sibling edits') {
        entries.push({ path: 'neighbor.txt', content: 'X' });
      }

      const state = { files: { entries }, view: 'preserved' };
      const w = await store.upsertWorkspaceIdeState({ workspaceId: ws.id, state });
      const git = (...args: string[]) => execFileSync('git', args, { cwd: checkout, encoding: 'utf8' }).trim();

      const seedGit = async () => {
        git('init', '-q', '--template=');
        await writeFile(join(checkout, 'app.txt'), 'A');
        await writeFile(join(checkout, 'data.bin'), Buffer.from('AP8=', 'base64'));
        git('add', 'app.txt', 'data.bin');

        if (retention === 'sibling edits') {
          await writeFile(join(checkout, 'neighbor.txt'), 'X');
          git('add', 'neighbor.txt');
        }

        git('update-index', '--chmod=+x', 'app.txt');
        git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture');

        return saveGitGeneration(db, scope, w.version, state, { ...scope, checkout, commit: git('rev-parse', 'HEAD') });
      };

      const a = await seedGit();
      await store.upsertProjectIdeState({ projectId, state });

      // A workspace-only Git commit may change execution semantics without changing editor bytes.
      const projectBefore = await store.getProjectIdeState(projectId);
      await store.createSession({ userId: owner, token: suffix, expiresAt: new Date(Date.now() + 60000) });

      const jobs: string[] = [];
      const inspected: Buffer[] = [];

      /*
       * Single-backend PGlite cannot hold the dedicated advisory-lock connection alongside the pooled query connection.
       * Use the existing keyed test mutex for deployment admission only. All rows, archives and CAS operations use Prisma.
       */
      const mutex = new TestApiStore();
      vi.spyOn(store, 'withSerializedMutation').mockImplementation(mutex.withSerializedMutation.bind(mutex));
      vi.stubEnv('WORKSPACE_MANAGER_URL', 'http://127.0.0.1:1');
      vi.stubEnv('WORKSPACE_MANAGER_SHARED_SECRET', 'recipe-local');
      vi.stubEnv('INTERNAL_API_SHARED_SECRET', 'recipe-local');

      const app = await buildApiApp({
        store,
        verifiedEditorExport: true,
        savedGenerationRecipe: {
          db,
          enqueue: async (job) => {
            jobs.push(JSON.stringify(job));
          },
          inspectArchive: async (bytes) => {
            inspected.push(Buffer.from(bytes));
          },
        },
      });

      let token = suffix as string;

      const headers = () => ({ authorization: 'Bearer ' + token });

      const observe = async () => {
        const res = await app.inject({
          method: 'GET',
          url: `/projects/${projectId}/export/zip`,
          headers: headers(),
        });
        expect(res.statusCode).toBe(200);

        const body = res.json();
        expect(typeof body.editorObservationId).toBe('string');

        return {
          activityId: body.editorObservationId,
          generation: body.generation,
          bytes: Buffer.from(body.archive.base64, 'base64'),
          manifestVersion: body.manifestVersion,
        };
      };

      const opened = await observe();
      expect(opened.manifestVersion).toBe(projectBefore!.version);
      expect(opened.bytes).toEqual(await readWorkspaceGeneration(db, a));

      git('update-index', '--chmod=-x', 'app.txt');
      git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'mode only');

      const later = await saveGitGeneration(db, scope, a.version, state, {
        ...scope,
        checkout,
        commit: git('rev-parse', 'HEAD'),
      });
      expect(await store.getProjectIdeState(projectId)).toEqual(projectBefore);
      expect(later.version).toBe(a.version + 1);

      const inventory = async (ref: typeof a) =>
        filesFromZipBase64((await readWorkspaceGeneration(db, ref)).toString('base64'));

      const paths = entries.map((file) => file.path);

      expect(await inventory(later)).toEqual(await inventory(a));
      expect((await readGitGenerationModes(db, a, paths)).get('app.txt')).toBe('100755');
      expect((await readGitGenerationModes(db, later, paths)).get('app.txt')).toBe('100644');

      const write = (activityId: string, target = scope) =>
        commitVerifiedEditorGeneration(
          db,
          target,
          opened.manifestVersion,
          { activityId, actorUserId: owner! },
          {
            path: 'app.txt',
            content: 'B',
          },
        );
      await expect(write(opened.activityId)).rejects.toThrow();

      const current = await observe();

      const other = await store.createWorkspace({ projectId, name: 'secondary', runtimeMode: 'local' });
      await expect(write(current.activityId, { ...scope, workspaceId: other.id })).rejects.toThrow();
      await expect(write('missing')).rejects.toThrow();
      await expect(write('')).rejects.toThrow();
      await expect(
        commitVerifiedEditorGeneration(
          db,
          scope,
          opened.manifestVersion,
          { activityId: current.activityId, actorUserId: 'other' },
          { path: 'app.txt', content: 'B' },
        ),
      ).rejects.toThrow();
      expect(await store.getProjectIdeState(projectId)).toEqual(projectBefore);

      const save = async (
        id: string | undefined,
        version: number,
        previous: string,
        content: string,
        sessionId = ws.id,
        path = 'app.txt',
      ) =>
        app.inject({
          method: 'POST',
          url: `/projects/${projectId}/files/import/zip`,
          headers: headers(),
          payload: {
            editorSessionId: sessionId,
            editorObservationId: id,
            sourceVersion: version,
            previousContents: { [path]: previous },
            zipBase64: (await archiveFiles([{ path, content }])).toString('base64'),
          },
        });

      if (retention === 'sibling edits') {
        const alternate = randomUUID();
        await store.createSession({ userId: owner, token: alternate, expiresAt: new Date(Date.now() + 60000) });
        token = alternate;

        const competing = await observe();
        token = suffix;

        const first = await save(current.activityId, current.manifestVersion, 'A', 'B');
        expect(first.statusCode).toBe(200);
        token = alternate;
        expect(
          (await save(competing.activityId, competing.manifestVersion, 'X', 'stale', ws.id, 'neighbor.txt')).statusCode,
        ).toBe(409);
        token = suffix;

        const ack = first.json().editorSave;
        expect((await save(ack.editorObservationId, ack.version, 'wrong', 'Y', ws.id, 'neighbor.txt')).statusCode).toBe(
          409,
        );

        const final = await save(ack.editorObservationId, ack.version, 'X', 'Y', ws.id, 'neighbor.txt');
        expect(final.statusCode).toBe(200);
        expect(await inventory(final.json().generation)).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ path: 'app.txt', content: 'B' }),
            expect.objectContaining({ path: 'neighbor.txt', content: 'Y' }),
          ]),
        );
        await app.close();

        return;
      }

      const where = { key: later.key + '/modes' };
      const table = await db.projectStorageObject.findUniqueOrThrow({ where });

      const countProofs = () =>
        db.projectActivity.count({ where: { projectId, action: 'project.export_zip.verified_parent' } });

      const count = await countProofs();

      const rejectExport = async () => {
        const res = await app.inject({ method: 'GET', url: `/projects/${projectId}/export/zip`, headers: headers() });
        expect(res.statusCode).toBe(409);
        expect(res.json()).not.toHaveProperty('editorObservationId');
        expect(await countProofs()).toBe(count);
        expect((await save(current.activityId, current.manifestVersion, 'A', 'B')).statusCode).toBe(409);
        expect(await store.getProjectIdeState(projectId)).toEqual(projectBefore);
      };

      // Manipulate only this synthetic fixture, including a replacement with its own consistent digest.
      await db.projectStorageObject.delete({ where });
      await rejectExport();
      await db.projectStorageObject.create({ data: table });

      const data = JSON.parse(Buffer.from(table.contentBase64, 'base64').toString());

      for (const entries of [
        data.entries.slice(1),
        data.entries.map(([path, mode]: [string, string]) => [path, mode === '100644' ? '100755' : '100644']),
      ]) {
        const changed = Buffer.from(JSON.stringify({ ...data, entries }));
        await db.projectStorageObject.update({
          where,
          data: {
            contentBase64: changed.toString('base64'),
            byteLength: changed.length,
            contentHash: createHash('sha256').update(changed).digest('hex'),
          },
        });
        await rejectExport();
      }
      await db.projectStorageObject.update({
        where,
        data: { contentBase64: table.contentBase64, byteLength: table.byteLength, contentHash: table.contentHash },
      });

      const deleted = await observe();
      await db.projectActivity.delete({ where: { id: deleted.activityId } });

      for (const id of [undefined, opened.activityId, deleted.activityId]) {
        expect((await save(id, current.manifestVersion, 'A', 'B')).statusCode).toBe(409);
      }
      expect((await save(current.activityId, current.manifestVersion, 'A', 'B', other.id)).statusCode).toBe(409);
      secondUser = (
        await store.createUser({
          email: 'second-' + suffix + '@example.invalid',
          name: 'fixture',
          passwordHash: 'disabled',
        })
      ).id;
      await store.addMember({ organizationId: org, userId: secondUser, roleKey: 'admin' });
      token = randomUUID();
      await store.createSession({ userId: secondUser, token, expiresAt: new Date(Date.now() + 60000) });
      expect((await save(current.activityId, current.manifestVersion, 'A', 'B')).statusCode).toBe(409);
      token = suffix;

      const saved = await save(current.activityId, current.manifestVersion, 'A', 'B\n');
      expect(saved.statusCode, saved.body).toBe(200);

      const b = saved.json().generation;
      expect((await inventory(b)).find((file) => file.path === 'app.txt')?.content).toBe('B\n');
      expect((await readGitGenerationModes(db, b, paths)).get('app.txt')).toBe('100644');
      expect((await save(current.activityId, current.manifestVersion, 'A', 'B\n')).statusCode).toBe(409);

      const login = await app.inject({
        method: 'POST',
        url: '/auth/login',
        payload: { email: suffix + '@example.invalid', password: suffix },
      });
      expect(login.statusCode).toBe(200);
      token = login.json().token;
      expect(token).not.toBe(suffix);

      const reopened = await observe();
      expect(reopened.bytes).toEqual(await readWorkspaceGeneration(db, b));
      expect(reopened.generation).toEqual(b);
      expect(reopened.manifestVersion).toBe(saved.json().editorSave.version);
      expect(await inventory(b)).toContainEqual({ path: 'data.bin', content: 'AP8=', encoding: 'base64' });

      for (const invalid of [
        { ...b, version: b.version + 100 },
        { ...b, contentHash: '0'.repeat(64) },
        { ...b, workspaceId: other.id },
      ]) {
        const refused = await app.inject({
          method: 'POST',
          url: `/projects/${projectId}/deployments`,
          headers: headers(),
          payload: {
            provider: 'server',
            workspaceId: ws.id,
            savedGeneration: invalid,
          },
        });
        expect(refused.statusCode).toBe(409);
        expect(jobs).toHaveLength(0);
        expect(await db.deployment.count({ where: { projectId } })).toBe(0);
      }

      const selected = await app.inject({
        method: 'POST',
        url: `/projects/${projectId}/deployments`,
        headers: headers(),
        payload: { provider: 'server', workspaceId: ws.id, savedGeneration: reopened.generation },
      });
      expect(selected.statusCode, selected.body).toBe(202);
      expect(jobs).toHaveLength(1);
      expect(
        (await db.deployment.findUniqueOrThrow({ where: { id: selected.json().deployment.id } })).metadata,
      ).toMatchObject({
        savedGeneration: b,
        queuedDispatch: 'dispatching',
      });
      expect(JSON.parse(jobs[0])).toMatchObject({ deploymentId: selected.json().deployment.id, savedGeneration: b });

      const c = await save(reopened.activityId, reopened.manifestVersion, 'B\n', 'C');
      expect(c.statusCode, c.body).toBe(200);
      expect((await inventory(c.json().generation)).find((file) => file.path === 'app.txt')?.content).toBe('C');

      const build = (job: string) =>
        app.inject({
          method: 'POST',
          url: '/internal/deployments/build',
          headers: {
            authorization: 'Bearer recipe-local',
            'content-type': 'application/json',
          },
          payload: job,
        });
      expect(
        (await build(JSON.stringify({ ...JSON.parse(jobs[0]), savedGeneration: c.json().generation }))).statusCode,
      ).toBe(409);
      expect(inspected).toHaveLength(0);

      if (retention === 'lost') {
        await db.projectStorageObject.delete({ where: { key: b.key + '/modes' } });

        const refused = await build(jobs[0]);
        expect(refused.statusCode).toBe(409);
        expect(refused.json().code).toBe('SAVED_GENERATION_INVALID_MODE_EVIDENCE');
        expect(inspected).toHaveLength(0);
        expect((await build(jobs[0])).statusCode).toBe(409);
        await app.close();

        return;
      }

      const result = await build(jobs[0]);
      expect(result.statusCode).toBe(409);
      expect(result.json().code).toBe('SOURCE_OBSERVATION_MISSING_TRUSTED_BYTE_OBSERVATION');
      expect((await build(jobs[0])).statusCode).toBe(409);
      expect(inspected).toEqual([reopened.bytes]);
      await app.close();
    } finally {
      vi.unstubAllEnvs();

      try {
        if (org) {
          await db.organization.delete({ where: { id: org } });
        }

        if (secondUser) {
          await db.user.delete({ where: { id: secondUser } });
        }

        if (owner) {
          await db.user.delete({ where: { id: owner } });
        }
      } finally {
        await db.$disconnect();
        await rm(checkout, { recursive: true, force: true });
      }
    }
  },
);
