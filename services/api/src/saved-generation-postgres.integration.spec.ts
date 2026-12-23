import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { PrismaApiStore } from './prisma-store.js';
import { decodeFileContent, filesFromZipBase64, LocalProjectStorage } from './project-storage.js';
import { readWorkspaceGeneration, saveWorkspaceGeneration } from './saved-generation.js';

const ciDatabase =
  process.env.GITHUB_ACTIONS === 'true' &&
  process.env.GITHUB_WORKFLOW === 'Production CI' &&
  process.env.GITHUB_JOB === 'ci';

const required = ciDatabase || process.env.SAVED_GENERATION_POSTGRES_PROOF === '1';

it.skipIf(!required)(
  'commits exactly one competing generation, preserves B and rolls back a failed archive insert',
  async () => {
    // Fail inside the selected test on missing configuration or connectivity.
    const connection = process.env.DATABASE_URL;

    if (!connection || !URL.canParse(connection)) {
      throw new Error('Disposable local PostgreSQL proof database required');
    }

    const url = new URL(connection);

    if (
      url.protocol !== 'postgresql:' ||
      url.hostname !== '127.0.0.1' ||
      url.search ||
      url.hash ||
      (ciDatabase ? url.port !== '55432' || url.pathname !== '/vibecore' : url.pathname !== '/panel_proof')
    ) {
      throw new Error('Disposable local PostgreSQL proof database required');
    }

    const root = await mkdtemp(join(tmpdir(), 'generation-pg-'));
    vi.stubEnv('PROJECT_STORAGE_DIR', root);

    const first = new PrismaApiStore();
    const second = new PrismaApiStore();
    const storage = new LocalProjectStorage();
    const suffix = randomUUID();

    let owner: string | undefined;
    let organization: string | undefined;

    try {
      owner = (
        await first.createUser({ email: suffix + '@example.invalid', name: 'Fixture', passwordHash: 'disabled' })
      ).id;
      organization = (await first.createOrganization({ name: 'Fixture', slug: suffix, ownerUserId: owner })).id;

      const project = await first.createProject({ organizationId: organization, name: 'Fixture', slug: suffix });
      const other = await first.createProject({ organizationId: organization, name: 'Other', slug: 'other-' + suffix });
      const workspace = await first.createWorkspace({ projectId: project.id, name: 'Fixture', runtimeMode: 'local' });
      const scope = { projectId: project.id, workspaceId: workspace.id };
      const start = await first.upsertWorkspaceIdeState({ workspaceId: workspace.id, state: {} });

      async function fixture(label: string, byte: number) {
        const files = await storage.writeFiles(
          project.id,
          [
            { path: 'app.txt', content: label },
            { path: 'data.bin', content: Buffer.from([0, byte, 255]).toString('base64'), encoding: 'base64' },
          ],
          workspace.id,
        );
        return {
          files: {
            entries: files.map(({ path, content, encoding }) => ({ path, content, encoding: encoding ?? 'utf8' })),
          },
        };
      }

      const bState = await fixture('B', 1);
      const b = await saveWorkspaceGeneration(first.prisma, scope, start.version, bState);
      expect(b).toMatchObject({ ...scope, version: start.version + 1 });

      const archivedB = await readWorkspaceGeneration(second.prisma, b);
      const variants = [await fixture('C1', 2), await fixture('C2', 3)];
      const clients = [first, second];
      await expect(
        saveWorkspaceGeneration(second.prisma, { ...scope, projectId: other.id }, b.version, variants[0]),
      ).rejects.toMatchObject({ code: 'SAVED_GENERATION_GENERATION_CONFLICT' });

      const results = await Promise.allSettled(
        clients.map((s, i) => saveWorkspaceGeneration(s.prisma, scope, b.version, variants[i])),
      );

      const winner = results.findIndex((r) => r.status === 'fulfilled');
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(results[1 - winner]).toMatchObject({
        status: 'rejected',
        reason: { code: 'SAVED_GENERATION_GENERATION_CONFLICT' },
      });

      const result = results[winner];

      if (result.status !== 'fulfilled') {
        throw new Error('Missing winning generation');
      }

      const c = result.value;
      expect(c).toMatchObject({ ...scope, version: b.version + 1 });

      const head = () => second.getWorkspaceIdeState(workspace.id);
      expect(await head()).toMatchObject({ version: c.version, state: variants[winner] });

      const objects = () =>
        first.prisma.projectStorageObject.findMany({
          where: { projectId: project.id, kind: 'saved-workspace-generation' },
          orderBy: { key: 'asc' },
          select: { key: true },
        });
      expect(await objects()).toEqual([{ key: b.key }, { key: c.key }]);

      const readFiles = async (bytes: Buffer) =>
        Object.fromEntries(
          (await filesFromZipBase64(bytes.toString('base64'))).map((f) => [
            f.path,
            decodeFileContent(f.content, f.encoding),
          ]),
        );
      expect(await readFiles(await readWorkspaceGeneration(second.prisma, c))).toEqual({
        'app.txt': Buffer.from('C' + (winner + 1)),
        'data.bin': Buffer.from([0, winner + 2, 255]),
      });
      expect(await readWorkspaceGeneration(second.prisma, b)).toEqual(archivedB);
      expect(await readFiles(archivedB)).toEqual({ 'app.txt': Buffer.from('B'), 'data.bin': Buffer.from([0, 1, 255]) });

      // An existing next key forces an insert failure after the successful row update inside the transaction.
      const nextKey = c.key.slice(0, c.key.lastIndexOf('/') + 1) + (c.version + 1);
      await first.prisma.projectStorageObject.create({
        data: {
          projectId: project.id,
          key: nextKey,
          kind: 'saved-workspace-generation',
          byteLength: 0,
          contentBase64: '',
          contentHash: createHash('sha256').digest('hex'),
        },
      });
      await expect(saveWorkspaceGeneration(first.prisma, scope, c.version, bState)).rejects.toMatchObject({
        code: 'P2002',
      });
      expect(await head()).toMatchObject({ version: c.version, state: variants[winner] });

      // The descriptor is also create-only. A collision must roll back the ZIP insert and the head CAS.
      await first.prisma.projectStorageObject.delete({ where: { key: nextKey } });

      const descriptorKey = nextKey + '/reference-v1';

      const collision = await first.prisma.projectStorageObject.create({
        data: {
          projectId: project.id,
          key: descriptorKey,
          kind: 'saved-generation-reference-v1',
          byteLength: 0,
          contentBase64: '',
          contentHash: createHash('sha256').digest('hex'),
        },
      });
      await expect(saveWorkspaceGeneration(first.prisma, scope, c.version, bState)).rejects.toMatchObject({
        code: 'P2002',
      });
      expect(await second.prisma.projectStorageObject.findUnique({ where: { key: descriptorKey } })).toEqual(collision);
      expect(await objects()).toEqual([{ key: b.key }, { key: c.key }]);
      expect(await head()).toMatchObject({ version: c.version, state: variants[winner] });
      expect(await readWorkspaceGeneration(second.prisma, b)).toEqual(archivedB);
    } finally {
      try {
        if (organization) {
          await first.prisma.organization.delete({ where: { id: organization } });
        }

        if (owner) {
          await first.prisma.user.delete({ where: { id: owner } });
        }
      } finally {
        vi.unstubAllEnvs();
        await Promise.all([
          first.prisma.$disconnect(),
          second.prisma.$disconnect(),
          rm(root, { recursive: true, force: true }),
        ]);
      }
    }
  },
);
