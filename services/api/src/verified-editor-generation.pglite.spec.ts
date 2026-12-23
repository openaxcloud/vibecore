import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { PrismaApiStore } from './prisma-store.js';
import { filesFromZipBase64 } from './project-storage.js';
import {
  commitVerifiedEditorGeneration,
  readWorkspaceGeneration,
  readGitGenerationModes,
  saveGitGeneration,
  saveWorkspaceGeneration,
} from './saved-generation.js';

it.skipIf(process.env.VERIFIED_EDITOR_PGLITE !== '1').each(['bytes', 'git-modes'] as const)(
  'commits both heads and the immutable ZIP for %s, or leaves all three unchanged',
  async (policy) => {
    expect(process.env.DATABASE_URL).toBe('postgresql://postgres@127.0.0.1:55439/skills_proof');
    expect(process.env.NODE_ENV).toBe('test');

    let store = new PrismaApiStore();
    let db = store.prisma;

    async function reopen() {
      await db.$disconnect();

      // Same single-backend handoff as skills-persistence.integration.spec.ts.
      await new Promise((resolve) => setTimeout(resolve, 100));
      store = new PrismaApiStore();
      db = store.prisma;
    }

    const suffix = randomUUID();

    const checkout = await mkdtemp(join(tmpdir(), 'verified-editor-'));

    let owner: string | undefined;
    let org: string | undefined;

    try {
      owner = (
        await store.createUser({ email: suffix + '@example.invalid', name: 'fixture', passwordHash: 'disabled' })
      ).id;
      org = (await store.createOrganization({ name: 'fixture', slug: suffix, ownerUserId: owner })).id;

      const projectId = (await store.createProject({ organizationId: org, name: 'fixture', slug: suffix })).id;
      const ws = await store.createWorkspace({ projectId, name: 'primary', runtimeMode: 'local' });
      const scope = { projectId, workspaceId: ws.id };

      const entries = [
        { path: 'app.txt', content: 'A' },
        { path: 'data.bin', content: 'AP8=', encoding: 'base64' },
      ];

      const state = { files: { entries }, view: 'preserved' };
      const w = await store.upsertWorkspaceIdeState({ workspaceId: ws.id, state });
      const git = (...args: string[]) => execFileSync('git', args, { cwd: checkout, encoding: 'utf8' }).trim();

      const seedGit = async () => {
        git('init', '-q', '--template=');
        await writeFile(join(checkout, 'app.txt'), 'A');
        await writeFile(join(checkout, 'data.bin'), Buffer.from('AP8=', 'base64'));
        git('add', 'app.txt', 'data.bin');
        git('update-index', '--chmod=+x', 'app.txt');
        git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture');

        return saveGitGeneration(db, scope, w.version, state, { ...scope, checkout, commit: git('rev-parse', 'HEAD') });
      };

      const a = policy === 'bytes' ? await saveWorkspaceGeneration(db, scope, w.version, state) : await seedGit();
      const p = await store.upsertProjectIdeState({ projectId, state: { files: { entries: entries.slice(0, 1) } } });
      const edit = { path: 'app.txt', content: 'B-é\r\n' };
      const write = (version: number) => commitVerifiedEditorGeneration(db, scope, version, a, edit);
      await expect(write(p.version)).rejects.toMatchObject({ code: 'SAVED_GENERATION_GENERATION_CONFLICT' });
      await store.upsertProjectIdeState({ projectId, state, expectedVersion: p.version });

      const start = await store.upsertProjectIdeState({ projectId, state, expectedVersion: p.version + 1 });
      expect(start.version).not.toBe(a.version);
      await expect(
        commitVerifiedEditorGeneration(db, { ...scope, workspaceId: 'another' }, start.version, a, edit),
      ).rejects.toThrow();
      await expect(
        commitVerifiedEditorGeneration(db, scope, start.version, { ...a, contentHash: '0'.repeat(64) }, edit),
      ).rejects.toThrow();

      const collision = a.key.slice(0, a.key.lastIndexOf('/') + 1) + (a.version + 1);
      await db.projectStorageObject.create({
        data: {
          projectId,
          key: collision,
          kind: 'fixture',
          byteLength: 0,
          contentBase64: '',
          contentHash: createHash('sha256').digest('hex'),
        },
      });
      await expect(write(start.version)).rejects.toMatchObject({ code: 'P2002' });

      // Independently reopen after the failed insert and verify the committed rows.
      await reopen();
      expect(await store.getWorkspaceIdeState(ws.id)).toMatchObject({ version: a.version, state });
      expect(await store.getProjectIdeState(projectId)).toMatchObject({ version: start.version, state });
      await db.projectStorageObject.delete({ where: { key: collision } });

      const b = await write(start.version);
      expect(b.projectVersion).toBe(start.version + 1);
      expect(b.generation.version).toBe(a.version + 1);

      if (policy === 'git-modes') {
        expect(await readGitGenerationModes(db, b.generation, ['app.txt', 'data.bin'])).toEqual(
          new Map([
            ['app.txt', '100755'],
            ['data.bin', '100644'],
          ]),
        );
      }

      const inspect = async () =>
        filesFromZipBase64((await readWorkspaceGeneration(db, b.generation)).toString('base64'));
      expect(await inspect()).toEqual(
        expect.arrayContaining([
          { path: 'app.txt', content: edit.content, encoding: 'utf8' },
          { path: 'data.bin', content: 'AP8=', encoding: 'base64' },
        ]),
      );

      const bState = {
        view: 'preserved',
        files: { entries: [{ path: 'app.txt', content: edit.content }, entries[1]] },
      };
      expect(await store.getProjectIdeState(projectId)).toMatchObject({ version: b.projectVersion, state: bState });
      expect(await store.getWorkspaceIdeState(ws.id)).toMatchObject({ version: b.generation.version, state: bState });

      const compete = (content: string) =>
        commitVerifiedEditorGeneration(db, scope, b.projectVersion, b.generation, { ...edit, content });

      const results = await Promise.allSettled([compete('C1'), compete('C2')]);
      await reopen();
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);

      const winner = results[0].status === 'fulfilled' ? 'C1' : 'C2';
      expect(await store.getProjectIdeState(projectId)).toMatchObject({
        version: b.projectVersion + 1,
        state: { files: { entries: [{ path: 'app.txt', content: winner }, entries[1]] } },
      });
      expect(await store.getWorkspaceIdeState(ws.id)).toMatchObject({
        version: b.generation.version + 1,
        state: { files: { entries: [{ path: 'app.txt', content: winner }, entries[1]] } },
      });
      expect((await inspect()).find((f) => f.path === 'app.txt')?.content).toBe(edit.content);
    } finally {
      try {
        if (org) {
          await db.organization.delete({ where: { id: org } });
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
