/**
 * Real Prisma/PostgreSQL transactions, synthetic metadata and receipt fixtures.
 * Opt in with a dedicated loopback control database; never uses shared QA.
 * Physical archive/application behavior belongs to the separate physical harness.
 */
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDatabaseClient, type DatabaseClient } from '@vibecore/database';
import { ciphertextKeyId, decryptJson, encryptJson, reencryptJson } from '@vibecore/security';
import JSZip from 'jszip';
import { Client } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildApiApp } from '../app.js';
import type { DatabaseRestorePorts, RestoreExecution, RestoreScope } from '../database-restore-contract.js';
import { RestoreConsumerRegistry } from '../database-restore-consumer-registry.js';
import { lockRestoreAdmissionScope } from '../database-restore-admission.js';
import { DatabaseRestoreCoordinator } from '../database-restore-executor.js';
import { PrismaDatabaseRestoreRepository } from '../database-restore-repository.js';
import {
  PrismaRestoreWorkAdmission,
  type RestoreWorkScope,
  type RestoreWorkTicket,
} from '../database-restore-work-admission.js';
import { encryptionCorpusStatus, rotateEncryptedCorpus } from '../encryption-rotation.js';
import { PrismaApiStore } from '../prisma-store.js';
import { NoopProvisioner } from '#test-source/database-provisioner';
import { guardProjectDeletion } from '#test-source/database-restore-binding';

const dedicatedUrl = process.env.RESTORE_TEST_DATABASE_URL;
const run = dedicatedUrl ? describe : describe.skip;
const digest = 'a'.repeat(64);

let prisma: DatabaseClient;
let store: PrismaApiStore;
let repository: PrismaDatabaseRestoreRepository;

const organizations: string[] = [];
const users: string[] = [];

function deferred() {
  let resolve!: () => void;

  const promise = new Promise<void>((done) => {
    resolve = done;
  });

  return { promise, resolve };
}

async function observeAdmission(phase: string, operation: Promise<RestoreExecution>) {
  const startedAt = performance.now();

  try {
    return await operation;
  } catch (error) {
    const failure = error as { code?: unknown; message?: unknown; meta?: { error?: unknown } };

    if (failure?.code === 'P2028') {
      const diagnostic = `${String(failure.message ?? '')} ${String(failure.meta?.error ?? '')}`;

      // Never emit a query, connection string, parameter or raw exception.
      console.error(
        JSON.stringify({
          event: 'RESTORE_ADMISSION_TRANSACTION_DIAGNOSTIC',
          phase,
          code: 'P2028',
          elapsedMs: Math.round(performance.now() - startedAt),
          expired: /expired transaction|transaction.*expired/i.test(diagnostic),
          closed: /already closed/i.test(diagnostic),
          startFailed: /start a transaction|acquir.*transaction/i.test(diagnostic),
          timeoutMs: Number(/timeout.*?(\d+)\s*ms/i.exec(diagnostic)?.[1]) || undefined,
        }),
      );
    }

    throw error;
  }
}

run('restore repository (dedicated local PostgreSQL)', () => {
  beforeAll(() => {
    const url = new URL(dedicatedUrl!);

    if (!['127.0.0.1', 'localhost'].includes(url.hostname) || url.port === '55439') {
      throw new Error('Restore tests require a dedicated loopback control database');
    }

    vi.stubEnv('DATABASE_URL', dedicatedUrl);
    vi.stubEnv('DB_ROLLBACK_ENABLED', 'true');
    vi.stubEnv('DB_BACKUP_BUCKET', '');
    vi.stubEnv('REDIS_URL', '');
    vi.stubEnv('WORKSPACE_MANAGER_URL', '');
    vi.stubEnv('INTERNAL_API_SHARED_SECRET', 'restore-owner-race-internal-fixture');
    vi.stubGlobal('fetch', () => {
      throw new Error('No provider or network allowed by restore admission fixture');
    });
    prisma = createDatabaseClient({ poolMax: 4 });
    store = new PrismaApiStore(prisma);
    repository = new PrismaDatabaseRestoreRepository(prisma);
  });

  afterEach(async () => {
    // Only the synthetic tenants created by this file, never a broad table wipe.
    for (const id of organizations.splice(0)) {
      await prisma.databaseRestoreAdmittedWork.deleteMany({ where: { organizationId: id } });
      await prisma.project.deleteMany({ where: { organizationId: id } });
      await prisma.organization.delete({ where: { id } });
    }
    for (const id of users.splice(0)) {
      await prisma.user.delete({ where: { id } });
    }
    vi.restoreAllMocks();
  });
  afterAll(async () => {
    await prisma?.$disconnect();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('reopens the same ZIP project with a fresh Prisma client after replacing its files', async () => {
    const root = await mkdtemp(join(tmpdir(), 'zip-reopen-'));
    const previousRoot = process.env.PROJECT_STORAGE_DIR;
    process.env.PROJECT_STORAGE_DIR = root;

    const firstFiles = {
      'ancien.md': Buffer.from('Été 東京\r\n'),
      'image.bin': Buffer.from([0, 255, 128, 65]),
      'empty.txt': Buffer.alloc(0),
    };
    const replacement = {
      'nouveau.md': Buffer.from('Après réimport\r\n'),
      'image.bin': Buffer.from([0, 254, 128, 66]),
      'empty.txt': Buffer.alloc(0),
    };

    async function encode(files: Record<string, Buffer>) {
      const archive = new JSZip();

      for (const [path, bytes] of Object.entries(files)) {
        archive.file(path, bytes);
      }

      return archive.generateAsync({ type: 'base64' });
    }

    async function checkExport(
      app: Awaited<ReturnType<typeof buildApiApp>>,
      id: string,
      token: string,
      files: Record<string, Buffer>,
    ) {
      const response = await app.inject({
        method: 'GET',
        url: `/projects/${id}/export/zip`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(200);

      const archive = await JSZip.loadAsync(Buffer.from(response.json().archive.base64, 'base64'));
      expect(Object.keys(archive.files).sort()).toEqual(Object.keys(files).sort());

      for (const [path, bytes] of Object.entries(files)) {
        expect(await archive.file(path)!.async('nodebuffer')).toEqual(bytes);
      }
    }

    let app: Awaited<ReturnType<typeof buildApiApp>> | undefined;
    let reader: DatabaseClient | undefined;

    try {
      app = await buildApiApp({ store });

      const name = randomUUID();

      const registered = await app.inject({
        method: 'POST',
        url: '/auth/register',
        payload: { name, organizationName: name, email: name + '@example.com', password: 'password123' },
      });
      expect(registered.statusCode).toBe(201);

      const { token, organization, user } = registered.json();
      organizations.push(organization.id);
      users.push(user.id);

      const headers = { authorization: `Bearer ${token}` };

      const created = await app.inject({
        method: 'POST',
        url: `/orgs/${organization.id}/projects/import/zip`,
        headers,
        payload: { name, zipBase64: await encode(firstFiles) },
      });
      expect(created.statusCode).toBe(201);

      const id = created.json().project.id;
      await checkExport(app, id, token, firstFiles);

      const witnesses = ['.git', '.vibecore-workspaces/secondary'];

      for (const path of witnesses) {
        await mkdir(join(root, id, path), { recursive: true });
        await writeFile(join(root, id, path, 'fixture.txt'), path, { flag: 'wx' });
      }

      const replaced = await app.inject({
        method: 'POST',
        url: `/projects/${id}/files/import/zip`,
        headers,
        payload: { zipBase64: await encode(replacement), replaceExisting: true },
      });
      expect(replaced.statusCode).toBe(200);
      await app.close();
      app = undefined;

      reader = createDatabaseClient({ poolMax: 1 });

      const reopenedStore = new PrismaApiStore(reader);
      const confirmed = await reopenedStore.getProjectIdeState(id);
      expect(confirmed?.projectId).toBe(id);

      const entries = (
        confirmed?.state as { files: { entries: { path: string; content: string; encoding?: 'base64' }[] } }
      ).files.entries;
      expect(entries.map((entry) => entry.path).sort()).toEqual(Object.keys(replacement).sort());

      for (const [path, bytes] of Object.entries(replacement)) {
        const entry = entries.find((file) => file.path === path)!;
        expect(Buffer.from(entry.content, entry.encoding ?? 'utf8')).toEqual(bytes);
        expect(await readFile(join(root, id, path))).toEqual(bytes);
      }

      app = await buildApiApp({ store: reopenedStore });
      await checkExport(app, id, token, replacement);

      for (const path of witnesses) {
        expect(await readFile(join(root, id, path, 'fixture.txt'), 'utf8')).toBe(path);
      }
    } finally {
      try {
        await app?.close();
      } finally {
        if (previousRoot === undefined) {
          delete process.env.PROJECT_STORAGE_DIR;
        } else {
          process.env.PROJECT_STORAGE_DIR = previousRoot;
        }

        await Promise.all([reader?.$disconnect(), rm(root, { recursive: true, force: true })]);
      }
    }
  });

  async function seed(environment: 'development' | 'production' = 'development') {
    const organization = await prisma.organization.create({
      data: { name: 'Restore repository fixture', slug: `restore-repository-${randomUUID()}` },
    });
    organizations.push(organization.id);

    const project = await store.createProject({ organizationId: organization.id, name: 'Fixture', slug: 'fixture' });

    const instance = await store.createDatabaseInstance({
      projectId: project.id,
      organizationId: organization.id,
      retentionDays: 7,
      environment,
    });

    const active = await store.updateDatabaseInstance(instance.id, { status: 'ACTIVE' });
    await store.upsertProjectSecret({
      projectId: project.id,
      key: environment === 'production' ? 'PROD_DATABASE_URL' : 'DATABASE_URL',
      valueEncrypted: 'fixture-cipher-original',
    });

    if (!active) {
      throw new Error('Fixture instance missing');
    }

    return {
      project,
      instance: active,
      expectedOrganizationId: organization.id,
      targetTimestamp: new Date(Date.now() - 60_000).toISOString(),
    };
  }

  it('retains terminal evidence on HTTP soft delete and purges it on confirmed permanent deletion', async () => {
    const { project, instance } = await seed();

    const user = await store.createUser({
      email: `retention-${randomUUID()}@example.invalid`,
      passwordHash: 'disabled-fixture',
    });
    users.push(user.id);
    await store.addMember({ organizationId: project.organizationId, userId: user.id, roleKey: 'owner' });

    const token = randomUUID();
    await store.createSession({ userId: user.id, token, expiresAt: new Date(Date.now() + 60000) });

    const where = { instanceId: instance.id };

    const counts = () =>
      Promise.all([
        prisma.databaseRestoreConsumer.count({ where }),
        prisma.databaseRestoreConsumerFreeze.count({ where }),
        prisma.databaseRestoreAdmittedWork.count({ where }),
      ]);

    // Completed control-plane history only. No restore, provider, or filesystem call.
    const restore = await prisma.databaseRestore.create({
      data: {
        databaseInstanceId: instance.id,
        status: 'COMPLETED',
        execution: {
          create: {
            phase: 'COMPLETED',
            expectedBindingVersion: 0,
            originalSecretEncrypted: 'synthetic',
            targetId: randomUUID(),
          },
        },
      },
    });

    const oldStorage = process.env.OBJECT_STORAGE_ENABLED;
    const oldRollback = process.env.DB_ROLLBACK_ENABLED;

    let app: Awaited<ReturnType<typeof buildApiApp>> | undefined;

    try {
      process.env.OBJECT_STORAGE_ENABLED = 'false';
      process.env.DB_ROLLBACK_ENABLED = 'false';

      const consumerId = randomUUID();

      const consumer = await prisma.databaseRestoreConsumer.create({
        data: {
          ...where,
          id: consumerId,
          kind: 'workload',
          uid: 'fixture',
          generation: 'g',
          state: 'DRAINED',
          drainedAt: new Date(),
          leaseUntil: new Date(),
          drainRestoreId: restore.id,
          drainAttemptToken: 'attempt',
          bindingVersion: 0,
          workspacePodBinding: {
            ...where,
            projectId: project.id,
            organizationId: project.organizationId,
            environment: instance.environment,
            consumerId,
            uid: 'fixture',
            generation: 'g',
            bindingVersion: 0,
            targetRef: null,
            podUid: 'fixture-pod',
          },
        },
      });
      await prisma.databaseRestoreConsumerFreeze.create({
        data: {
          ...where,
          operationId: restore.id,
          attemptToken: 'attempt',
          bindingVersion: 0,
          expectedIds: [consumer.id],
        },
      });
      await prisma.databaseRestoreAdmittedWork.create({
        data: {
          ...where,
          id: randomUUID(),
          projectId: project.id,
          organizationId: project.organizationId,
          environment: instance.environment,
          bindingVersion: 0,
          ownerIncarnation: 'fixture',
          settledAt: new Date(),
        },
      });

      const provisioner = new NoopProvisioner();
      const teardown = vi.spyOn(provisioner, 'teardown').mockResolvedValue(undefined);
      const files = vi.fn(async () => undefined);
      app = await buildApiApp({
        store,
        databaseProvisioner: provisioner,
        supprimerFichiersDuProjet: files,
        demonterWorkspace: async () => undefined,
        demonterApplicationPubliee: async () => undefined,
        emailProvider: {
          send: async () => {
            throw new Error('Unexpected fixture email');
          },
        },
      });

      const headers = { authorization: `Bearer ${token}` };
      const url = `/projects/${project.id}`;
      const routeApp = app;

      const assertBlocked = async () => {
        const before = await prisma.project.findUniqueOrThrow({ where: { id: project.id } });
        const evidence = await prisma.databaseRestoreConsumer.findUniqueOrThrow({ where: { id: consumerId } });

        for (const path of [url, url + '/permanent']) {
          const blocked = await routeApp.inject({ method: 'DELETE', url: path, headers });
          expect(blocked.statusCode).toBe(409);
          expect(await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).toEqual(before);
          expect(await prisma.databaseRestoreConsumer.findUniqueOrThrow({ where: { id: consumerId } })).toEqual(
            evidence,
          );
          expect(await counts()).toEqual([1, 1, 1]);
          expect(files).not.toHaveBeenCalled();
          expect(teardown).not.toHaveBeenCalled();
        }
      };
      await prisma.databaseRestoreConsumer.update({
        where: { id: consumerId },
        data: { state: 'ACTIVE', drainedAt: null },
      });
      await assertBlocked();
      await prisma.databaseRestoreConsumer.update({
        where: { id: consumerId },
        data: { state: 'DRAINED', drainedAt: consumer.drainedAt },
      });
      await prisma.databaseRestoreAdmittedWork.updateMany({ where, data: { settledAt: null } });
      await assertBlocked();
      await prisma.databaseRestoreAdmittedWork.updateMany({ where, data: { settledAt: new Date() } });

      // A terminal-looking consumer cannot release an unrelated freeze receipt.
      await prisma.databaseRestoreConsumerFreeze.updateMany({ where, data: { operationId: 'fixture-unmatched' } });
      expect((await app.inject({ method: 'DELETE', url: url + '/permanent', headers })).statusCode).toBe(409);
      expect(await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).toMatchObject({
        deletedAt: null,
        runtimeDeletionPending: false,
      });
      expect(files).not.toHaveBeenCalled();
      expect(teardown).not.toHaveBeenCalled();
      await prisma.databaseRestoreConsumerFreeze.updateMany({ where, data: { operationId: restore.id } });

      // Ordinary sibling projects can still be removed with or without an instance.
      for (const hasInstance of [false, true]) {
        const sibling = await store.createProject({
          organizationId: project.organizationId,
          name: 'Sibling',
          slug: 'sibling-' + hasInstance,
        });

        if (hasInstance) {
          await store.createDatabaseInstance({
            projectId: sibling.id,
            organizationId: project.organizationId,
            retentionDays: 7,
            environment: 'development',
          });
        }

        const siblingUrl = '/projects/' + sibling.id;
        expect((await app.inject({ method: 'DELETE', url: siblingUrl, headers })).statusCode).toBe(200);
        expect((await app.inject({ method: 'DELETE', url: siblingUrl + '/permanent', headers })).statusCode).toBe(200);
        expect(await counts()).toEqual([1, 1, 1]);
      }
      teardown.mockClear();
      files.mockClear();

      const soft = await app.inject({ method: 'DELETE', url, headers });
      expect(soft.statusCode).toBe(200);
      expect(soft.json().project).toMatchObject({ id: project.id, deletedAt: expect.any(String) });
      expect(await counts()).toEqual([1, 1, 1]);
      expect(
        (await prisma.databaseRestoreConsumer.findUniqueOrThrow({ where: { id: consumerId } })).workspacePodBinding,
      ).toEqual(consumer.workspacePodBinding);
      expect(files).not.toHaveBeenCalled();
      expect(teardown).not.toHaveBeenCalled();

      const permanent = await app.inject({
        method: 'DELETE',
        url: url + '/permanent',
        headers,
        payload: { confirmName: project.name },
      });
      expect(permanent.statusCode).toBe(200);
      expect(permanent.json()).toMatchObject({
        project: { id: project.id },
        externalTeardown: { complete: true, failed: [] },
      });
      expect(files).toHaveBeenCalledWith(project.id);
      expect(teardown).toHaveBeenCalledWith({ projectId: project.id });
      expect(await prisma.project.count({ where: { id: project.id } })).toBe(0);
      expect(await counts()).toEqual([0, 0, 0]);
      expect(await prisma.organization.count({ where: { id: project.organizationId } })).toBe(1);
    } finally {
      if (oldStorage === undefined) {
        delete process.env.OBJECT_STORAGE_ENABLED;
      } else {
        process.env.OBJECT_STORAGE_ENABLED = oldStorage;
      }

      if (oldRollback === undefined) {
        delete process.env.DB_ROLLBACK_ENABLED;
      } else {
        process.env.DB_ROLLBACK_ENABLED = oldRollback;
      }

      try {
        await app?.close();
      } finally {
        await prisma.databaseRestoreConsumerFreeze.deleteMany({ where });
        await prisma.databaseRestoreConsumer.deleteMany({ where });
      }
    }
  });

  it('excludes consumer admission while project deletion closes and after it commits', async () => {
    const { project, instance } = await seed();
    const client = createDatabaseClient({ poolMax: 1 });
    const registry = new RestoreConsumerRegistry(client);

    const admit = () =>
      registry.admit(
        {
          instanceId: instance.id,
          organizationId: project.organizationId,
          projectId: project.id,
          environment: instance.environment,
        },
        {
          uid: 'fixture-workspace',
          generation: 'fixture-generation',
          kind: 'workload',
          leaseUntil: new Date(Date.now() + 60000),
          bindingVersion: instance.bindingVersion ?? 0,
          targetRef: instance.activeTargetRef ?? null,
        },
      );

    try {
      await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "Project" WHERE id=${project.id} FOR UPDATE`;
        await guardProjectDeletion(tx, project.id, true);
        await expect(admit()).rejects.toMatchObject({ code: 'RESTORE_ADMISSION_BUSY' });
        await tx.project.update({
          where: { id: project.id },
          data: { runtimeDeletionPending: true, deletedAt: new Date() },
        });
      });
      await expect(admit()).rejects.toMatchObject({ code: 'RESTORE_INSTANCE_CHANGED' });
      expect(await prisma.databaseRestoreConsumer.count({ where: { instanceId: instance.id } })).toBe(0);
    } finally {
      await client.$disconnect();
    }
  });

  it('coordinates registered drain receipts and work debt across two PostgreSQL sessions', async () => {
    const fixture = await seed();
    const { instance } = fixture;
    const scope = {
      instanceId: instance.id,
      projectId: instance.projectId,
      organizationId: instance.organizationId,
      environment: instance.environment,
    };
    const binding = { bindingVersion: instance.bindingVersion ?? 0, targetRef: instance.activeTargetRef ?? null };
    const first = createDatabaseClient({ poolMax: 1 });
    const second = createDatabaseClient({ poolMax: 1 });
    const a = new RestoreConsumerRegistry(first);
    const b = new RestoreConsumerRegistry(second);
    const identity = (uid: string) => ({
      ...binding,
      uid,
      generation: 'synthetic-generation',
      kind: 'workload' as const,
      leaseUntil: new Date(Date.now() + 300_000),
    });
    try {
      const backend = (client: DatabaseClient) =>
        client.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
      const [[left], [right]] = await Promise.all([backend(first), backend(second)]);
      expect(left.pid).not.toBe(right.pid);

      const alpha = await a.admit(scope, identity('alpha'));
      await first.$transaction(async (tx) => {
        await lockRestoreAdmissionScope(tx, scope.projectId, scope.instanceId);
        await expect(b.admit(scope, identity('beta'))).rejects.toMatchObject({ code: 'RESTORE_ADMISSION_BUSY' });
      });
      const beta = await b.admit(scope, identity('beta'));
      const work = new PrismaRestoreWorkAdmission(first);
      const ticket = await work.admit({ ...scope, ...binding, ownerIncarnation: 'synthetic-worker' });
      const journal = await repository.admit(fixture);
      const attempt = { ...scope, operationId: journal.restore.id, attemptToken: randomUUID() };
      expect(await repository.claim(attempt.operationId, attempt.attemptToken)).toBeDefined();
      expect(
        await repository.checkpoint(attempt.operationId, attempt.attemptToken, 'PENDING', { phase: 'QUIESCING' }),
      ).toBe(true);

      const frozen = await a.freeze(attempt);
      expect(frozen.map((row) => row.id).sort()).toEqual([alpha.id, beta.id].sort());
      await expect(b.admit(scope, identity('later'))).rejects.toMatchObject({ code: 'RESTORE_ALREADY_RUNNING' });
      await a.confirmDrained(attempt, alpha);
      await expect(b.assertRegisteredConsumersDrained(attempt)).rejects.toMatchObject({
        code: 'RESTORE_CONSUMERS_NOT_DRAINED',
      });
      await b.confirmDrained(attempt, beta);
      await expect(a.assertRegisteredConsumersDrained(attempt)).rejects.toMatchObject({
        code: 'RESTORE_ADMITTED_WORK_PENDING',
      });
      await work.acknowledgeSettledWork(ticket);
      const receipt = await b.assertRegisteredConsumersDrained(attempt);
      expect(receipt).toMatchObject({
        ...attempt,
        ...binding,
        registeredConsumersDrained: true,
        globalQuiescenceProven: false,
      });
      expect(receipt.consumers).toHaveLength(2);
      for (const member of [alpha, beta]) {
        expect(receipt.consumers).toContainEqual(
          expect.objectContaining({
            id: member.id,
            uid: member.uid,
            generation: member.generation,
            kind: member.kind,
            instanceId: instance.id,
            ...binding,
            drainRestoreId: attempt.operationId,
            drainAttemptToken: attempt.attemptToken,
            state: 'DRAINED',
          }),
        );
      }
      expect(await a.assertRegisteredConsumersDrained(attempt)).toEqual(receipt);
    } finally {
      try {
        await prisma.databaseRestoreConsumerFreeze.deleteMany({ where: { instanceId: instance.id } });
        await prisma.databaseRestoreConsumer.deleteMany({ where: { instanceId: instance.id } });
      } finally {
        await Promise.all([first.$disconnect(), second.$disconnect()]);
      }
    }
  });

  for (const environment of ['development', 'production'] as const) {
    it(`${environment}: refuses a fresh transferred instance under the previously authorized organization`, async () => {
      const input = await seed(environment);
      const target = await prisma.organization.create({
        data: { name: 'Restore admission destination', slug: `restore-admission-target-${randomUUID()}` },
      });
      organizations.push(target.id);
      await store.transferProject({
        projectId: input.project.id,
        expectedSourceOrganizationId: input.expectedOrganizationId,
        targetOrganizationId: target.id,
      });
      const freshInstance = await store.getDatabaseInstanceByProject(input.project.id, environment);
      expect(freshInstance).toMatchObject({ organizationId: target.id });
      expect(await store.getProject(input.project.id)).toMatchObject({ organizationId: target.id });
      await expect(repository.admit({ ...input, instance: freshInstance! })).rejects.toMatchObject({
        code: 'RESTORE_INSTANCE_CHANGED',
      });
      expect(await prisma.databaseRestore.count({ where: { databaseInstanceId: input.instance.id } })).toBe(0);
      expect(
        await prisma.databaseRestoreExecution.count({ where: { restore: { databaseInstanceId: input.instance.id } } }),
      ).toBe(0);
    });

    for (const endpoint of ['restore', 'restores'] as const) {
      it(`${endpoint}/${environment}: refuses HTTP admission after a transfer commits between authorization and instance read`, async () => {
        const input = await seed(environment);
        const user = await store.createUser({
          email: `restore-owner-race-${randomUUID()}@example.invalid`,
          passwordHash: 'disabled-fixture',
        });
        users.push(user.id);
        await store.addMember({ organizationId: input.expectedOrganizationId, userId: user.id, roleKey: 'owner' });
        await store.upsertSubscription({
          organizationId: input.expectedOrganizationId,
          planKey: 'team',
          status: 'ACTIVE',
        });
        const session = `restore-owner-race-${randomUUID()}`;
        await store.createSession({
          userId: user.id,
          token: session,
          expiresAt: new Date(Date.now() + 60_000),
        });
        const target = await prisma.organization.create({
          data: { name: 'Restore race destination', slug: `restore-owner-target-${randomUUID()}` },
        });
        organizations.push(target.id);
        expect((await store.listOrganizations(user.id)).map((entry) => entry.id)).toEqual([
          input.expectedOrganizationId,
        ]);

        const transferClient = createDatabaseClient({ poolMax: 2 });
        const transferStore = new PrismaApiStore(transferClient);
        const realInstanceRead = store.getDatabaseInstanceByProject.bind(store);
        const admit = vi.spyOn(repository, 'admit');
        // Keep any wrongly admitted operation unclaimed. Admission itself below
        // is the real Prisma transaction; no driver or physical restore is faked.
        const claim = vi.spyOn(repository, 'claim').mockResolvedValue(undefined);
        const driver = vi.fn(async (): Promise<never> => {
          throw new Error('No physical driver permitted in authorization race fixture');
        });
        const available = vi.fn(async () => true);
        const ports: DatabaseRestorePorts = {
          available,
          validateArchive: driver,
          prepareTarget: driver,
          quiesceApplication: driver,
          reconnectAndReadback: driver,
          releaseApplication: driver,
          fenceAttempt: driver,
        };
        const coordinator = new DatabaseRestoreCoordinator({
          repository,
          ports,
          encryptConnection: () => {
            throw new Error('No target connection in admission fixture');
          },
          decryptConnection: () => {
            throw new Error('No target connection in admission fixture');
          },
        });
        const routeApp = await buildApiApp({
          store,
          databaseRestoreCoordinator: coordinator,
          emailProvider: {
            async send() {
              throw new Error('No email in admission fixture');
            },
          },
        });
        let transferCommitted = false;
        const read = vi
          .spyOn(store, 'getDatabaseInstanceByProject')
          .mockImplementationOnce(async (projectId, scope) => {
            expect(projectId).toBe(input.project.id);
            expect(scope).toBe(environment);
            expect(admit).not.toHaveBeenCalled();
            // This is a scheduling barrier, not a fabricated instance response:
            // the second client's production transfer commits before the real read.
            await transferStore.transferProject({
              projectId: input.project.id,
              expectedSourceOrganizationId: input.expectedOrganizationId,
              targetOrganizationId: target.id,
            });
            const project = await prisma.project.findUniqueOrThrow({ where: { id: input.project.id } });
            const instance = await prisma.databaseInstance.findUniqueOrThrow({ where: { id: input.instance.id } });
            expect(project.organizationId).toBe(target.id);
            expect(instance.organizationId).toBe(target.id);
            transferCommitted = true;
            return realInstanceRead(projectId, scope);
          });

        try {
          const response = await routeApp.inject({
            method: 'POST',
            url: `/projects/${input.project.id}/database/${endpoint}`,
            headers: { authorization: `Bearer ${session}` },
            payload: { environment, targetTimestamp: input.targetTimestamp },
          });
          expect(transferCommitted).toBe(true);
          expect(read).toHaveBeenCalledTimes(1);
          const restores = await prisma.databaseRestore.count({ where: { databaseInstanceId: input.instance.id } });
          const executions = await prisma.databaseRestoreExecution.count({
            where: { restore: { databaseInstanceId: input.instance.id } },
          });
          expect(
            {
              status: response.statusCode,
              restores,
              executions,
              claims: claim.mock.calls.length,
              driverCalls: driver.mock.calls.length,
            },
            'The source-authorized request must not admit or execute a restore under the new owner',
          ).toEqual({ status: 409, restores: 0, executions: 0, claims: 0, driverCalls: 0 });
          expect(response.json().code).toBe('RESTORE_INSTANCE_CHANGED');
          expect(admit).not.toHaveBeenCalled();
          expect(available).not.toHaveBeenCalled();
          expect(await transferStore.getProject(input.project.id)).toMatchObject({ organizationId: target.id });
          expect(
            await store.getProjectSecret(
              input.project.id,
              environment === 'production' ? 'PROD_DATABASE_URL' : 'DATABASE_URL',
            ),
          ).toMatchObject({ valueEncrypted: 'fixture-cipher-original' });
        } finally {
          await routeApp.close();
          await transferClient.$disconnect();
        }
      });
    }
  }

  async function prepared(
    execution: RestoreExecution,
    token: string,
    targetConnectionEncrypted = 'fixture-cipher-target',
  ) {
    const scope: RestoreScope = {
      operationId: execution.restore.id,
      instanceId: execution.instance.id,
      projectId: execution.instance.projectId,
      organizationId: execution.instance.organizationId,
      environment: execution.instance.environment,
      attemptToken: token,
    };
    expect(await repository.claim(execution.restore.id, token)).toBeDefined();

    // Explicit receipt fixtures isolate atomic persistence from driver behavior.
    expect(
      await repository.checkpoint(execution.restore.id, token, 'PENDING', {
        phase: 'CUTOVER',
        archive: {
          ...scope,
          archiveId: 'fixture-archive',
          manifestSha256: digest,
          expectedReadbackSha256: digest,
          sourceInstanceId: execution.instance.id,
          sourceSystemIdentifier: 'fixture-system',
          targetTimestamp: execution.restore.targetTimestamp!,
        },
        target: { ...scope, targetId: execution.targetId, systemIdentifier: 'fixture-system' },
        quiescence: { ...scope, receiptId: 'fixture-quiescence' },
        targetConnectionEncrypted,
      }),
    ).toBe(true);

    return scope;
  }

  async function queuedJournalMutations<First, Second>(
    operationId: string,
    first: (candidate: PrismaDatabaseRestoreRepository) => Promise<First>,
    second: (candidate: PrismaDatabaseRestoreRepository) => Promise<Second>,
  ): Promise<[First, Second]> {
    // Separate single-connection pools keep the observed backend PIDs stable.
    // A third real connection holds the journal row until both mutations have
    // demonstrably reached PostgreSQL lock waits; no repository method is mocked.
    const firstClient = createDatabaseClient({ poolMax: 1 });
    const secondClient = createDatabaseClient({ poolMax: 1 });
    const gate = new Client({ connectionString: dedicatedUrl });
    const pending: Promise<unknown>[] = [];
    let locked = false;

    try {
      await gate.connect();
      const [firstBackend, secondBackend] = await Promise.all([
        firstClient.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`,
        secondClient.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`,
      ]);
      expect(firstBackend[0].pid).not.toBe(secondBackend[0].pid);
      await gate.query('BEGIN');
      locked = true;
      await gate.query('SELECT "restoreId" FROM "DatabaseRestoreExecution" WHERE "restoreId" = $1 FOR UPDATE', [
        operationId,
      ]);

      const waitForDatabaseLock = async (pid: number, operation: Promise<unknown>) => {
        let settled = false;
        void operation.then(
          () => {
            settled = true;
          },
          () => {
            settled = true;
          },
        );
        const deadline = Date.now() + 5_000;

        while (Date.now() < deadline) {
          const result = await gate.query<{ blocked: boolean }>(
            'SELECT cardinality(pg_blocking_pids($1)) > 0 AS blocked',
            [pid],
          );

          if (result.rows[0]?.blocked) {
            return;
          }

          if (settled) {
            throw new Error('Journal mutation settled before the real database lock barrier');
          }

          await new Promise((done) => setTimeout(done, 10));
        }

        throw new Error('Journal mutation did not reach the real database lock barrier');
      };

      const firstResult = first(new PrismaDatabaseRestoreRepository(firstClient));
      pending.push(firstResult);
      await waitForDatabaseLock(firstBackend[0].pid, firstResult);
      const secondResult = second(new PrismaDatabaseRestoreRepository(secondClient));
      pending.push(secondResult);
      await waitForDatabaseLock(secondBackend[0].pid, secondResult);

      await gate.query('ROLLBACK');
      locked = false;
      return await Promise.all([firstResult, secondResult]);
    } finally {
      try {
        if (locked) {
          await gate.query('ROLLBACK');
        }
      } finally {
        await gate.end();
        await Promise.allSettled(pending);
        await Promise.all([firstClient.$disconnect(), secondClient.$disconnect()]);
      }
    }
  }

  it('admits exactly one concurrent operation for the same instance', async () => {
    const input = await seed();
    const entered = deferred();
    const release = deferred();

    const gated = prisma.$extends({
      query: {
        databaseRestoreExecution: {
          async create({ args, query }) {
            // The real PostgreSQL INSERT ran; only its transaction return is held.
            const row = await query(args);
            entered.resolve();
            await release.promise;

            return row;
          },
        },
      },
    });

    const first = new PrismaDatabaseRestoreRepository(gated as unknown as DatabaseClient);

    const outcome = observeAdmission('first-before-commit', first.admit(input)).then(
      (value) => ({ value, error: undefined }),
      (error: unknown) => ({ value: undefined, error }),
    );

    try {
      await Promise.race([
        entered.promise,
        outcome.then(() => {
          throw new Error('The real admission did not reach its transaction barrier');
        }),
      ]);
      expect(await prisma.databaseRestore.count({ where: { databaseInstanceId: input.instance.id } })).toBe(0);
      await expect(observeAdmission('concurrent-before-commit', repository.admit(input))).rejects.toMatchObject({
        code: 'RESTORE_ADMISSION_BUSY',
        statusCode: 409,
      });
    } finally {
      release.resolve();
      await outcome;
    }

    const admitted = await outcome;
    expect(admitted.error).toBeUndefined();
    expect(admitted.value?.active).toBe(true);
    await expect(observeAdmission('after-commit', repository.admit(input))).rejects.toMatchObject({
      code: 'RESTORE_ALREADY_RUNNING',
    });
    expect((await repository.get(admitted.value!.restore.id))?.targetId).toBe(admitted.value!.targetId);
    expect(await prisma.databaseRestore.count({ where: { databaseInstanceId: input.instance.id } })).toBe(1);
  });

  it('reports a busy project without inventing a restore, then safely admits a retry after release', async () => {
    const input = await seed();
    const lock = new Client({ connectionString: dedicatedUrl });
    await lock.connect();

    try {
      await lock.query('BEGIN');
      await lock.query('SELECT id FROM "Project" WHERE id = $1 FOR UPDATE', [input.project.id]);
      await expect(observeAdmission('unrelated-project-lock', repository.admit(input))).rejects.toMatchObject({
        code: 'RESTORE_ADMISSION_BUSY',
        statusCode: 409,
      });
      expect(await prisma.databaseRestore.count({ where: { databaseInstanceId: input.instance.id } })).toBe(0);
      expect((await store.getProjectSecret(input.project.id, 'DATABASE_URL'))?.valueEncrypted).toBe(
        'fixture-cipher-original',
      );
    } finally {
      await lock.query('ROLLBACK');
      await lock.end();
    }

    const admitted = await observeAdmission('retry-after-project-release', repository.admit(input));
    expect(admitted).toMatchObject({ active: true, phase: 'PENDING' });
    await expect(observeAdmission('retry-after-persisted-admission', repository.admit(input))).rejects.toMatchObject({
      code: 'RESTORE_ALREADY_RUNNING',
    });
    expect(await prisma.databaseRestore.count({ where: { databaseInstanceId: input.instance.id } })).toBe(1);
    expect((await repository.get(admitted.restore.id))?.targetId).toBe(admitted.targetId);
  });

  it('keeps development and production admission/binding scopes separate', async () => {
    const input = await seed();

    const production = await store.createDatabaseInstance({
      projectId: input.project.id,
      organizationId: input.project.organizationId,
      environment: 'production',
      retentionDays: 7,
    });

    const active = await store.updateDatabaseInstance(production.id, { status: 'ACTIVE' });
    await store.upsertProjectSecret({
      projectId: input.project.id,
      key: 'PROD_DATABASE_URL',
      valueEncrypted: 'fixture-production',
    });

    const developmentJob = await repository.admit(input);
    const productionJob = await repository.admit({ ...input, instance: active! });
    expect(developmentJob.restore.id).not.toBe(productionJob.restore.id);
    await prepared(developmentJob, 'fixture-development');
    await repository.cutover(developmentJob.restore.id, 'fixture-development');
    expect((await store.getProjectSecret(input.project.id, 'PROD_DATABASE_URL'))?.valueEncrypted).toBe(
      'fixture-production',
    );
    expect((await store.getDatabaseInstanceByProject(input.project.id, 'production'))?.bindingVersion).toBe(0);
  });

  it('locks both managed-secret and homonymous env-var writes while allowing unrelated configuration', async () => {
    const input = await seed();
    await repository.admit(input);

    for (const write of [
      () => store.upsertProjectSecret({ projectId: input.project.id, key: 'DATABASE_URL', valueEncrypted: 'other' }),
      () => store.deleteProjectSecret(input.project.id, 'DATABASE_URL'),
      () => store.upsertProjectEnvVar({ projectId: input.project.id, key: 'DATABASE_URL', value: 'other' }),
      () => store.deleteProjectEnvVar(input.project.id, 'DATABASE_URL'),
    ]) {
      await expect(write()).rejects.toMatchObject({ code: 'RESTORE_BINDING_LOCKED' });
    }
    await expect(
      store.upsertProjectEnvVar({ projectId: input.project.id, key: 'COLOR', value: 'blue' }),
    ).resolves.toMatchObject({ value: 'blue' });
    expect((await store.getProjectSecret(input.project.id, 'DATABASE_URL'))?.valueEncrypted).toBe(
      'fixture-cipher-original',
    );
  });

  it('refuses admission when a homonymous environment variable makes the binding ambiguous', async () => {
    const input = await seed();
    await store.upsertProjectEnvVar({ projectId: input.project.id, key: 'DATABASE_URL', value: 'fixture' });
    await expect(repository.admit(input)).rejects.toMatchObject({ code: 'RESTORE_BINDING_AMBIGUOUS' });
    expect(await prisma.databaseRestore.count({ where: { databaseInstanceId: input.instance.id } })).toBe(0);
  });

  it('refuses a legacy secret row without an encrypted connection before creating a restore', async () => {
    const input = await seed();
    await prisma.projectSecret.update({
      where: { projectId_key: { projectId: input.project.id, key: 'DATABASE_URL' } },
      data: { valueEncrypted: null },
    });
    await expect(repository.admit(input)).rejects.toMatchObject({ code: 'RESTORE_BINDING_MISSING' });
    expect(await prisma.databaseRestore.count({ where: { databaseInstanceId: input.instance.id } })).toBe(0);
  });

  it('holds project transfer/deletion until an early failure explicitly releases the journal', async () => {
    const input = await seed();
    const execution = await repository.admit(input);

    for (const mutation of [
      () => store.softDeleteProject(input.project.id),
      () => store.prepareProjectDeletion(input.project.id, input.project.organizationId),
      () => store.hardDeleteProject(input.project.id),
      () => store.transferProject({ projectId: input.project.id, targetOrganizationId: input.project.organizationId }),
    ]) {
      await expect(mutation()).rejects.toMatchObject({ code: 'RESTORE_PROJECT_LOCKED' });
    }
    await repository.claim(execution.restore.id, 'fixture-attempt');
    await repository.fail(execution.restore.id, 'fixture-attempt', 'RESTORE_ARCHIVE_INVALID');
    expect((await store.softDeleteProject(input.project.id)).deletedAt).toBeDefined();
  });

  it('keeps the durable target handle and deletion fence after an uncertain preparation failure', async () => {
    const input = await seed();
    const execution = await repository.admit(input);
    await repository.claim(execution.restore.id, 'fixture-attempt');
    expect(
      await repository.checkpoint(execution.restore.id, 'fixture-attempt', 'PENDING', { phase: 'PREPARING' }),
    ).toBe(true);
    await repository.fail(execution.restore.id, 'fixture-attempt', 'RESTORE_PREPARING_FAILED');
    expect(await repository.get(execution.restore.id)).toMatchObject({
      phase: 'RECOVERY_REQUIRED',
      resumePhase: 'PREPARING',
      active: true,
      targetId: execution.targetId,
    });
    await expect(repository.admit(input)).rejects.toMatchObject({ code: 'RESTORE_ALREADY_RUNNING' });
    await expect(store.hardDeleteProject(input.project.id)).rejects.toMatchObject({ code: 'RESTORE_PROJECT_LOCKED' });
    expect(await repository.get(execution.restore.id)).toBeDefined();
  });

  it('atomically activates initial provisioning once and rejects a later competing result', async () => {
    const input = await seed();
    const expected = await store.updateDatabaseInstance(input.instance.id, { status: 'PROVISIONING' });
    const expectedSecret = await store.getProjectSecret(input.project.id, 'DATABASE_URL');

    const first = await store.reconcileDatabaseProvisioning({
      expected: expected!,
      binding: { expectedSecret, valueEncrypted: 'first-provision-cipher' },
    });
    expect(first).toMatchObject({ status: 'ACTIVE', bindingVersion: 0 });
    expect(
      await store.reconcileDatabaseProvisioning({
        expected: expected!,
        binding: { expectedSecret, valueEncrypted: 'late-provision-cipher' },
      }),
    ).toBeUndefined();
    expect((await store.getProjectSecret(input.project.id, 'DATABASE_URL'))?.valueEncrypted).toBe(
      'first-provision-cipher',
    );
  });

  it('preserves an explicit secret change made while the provisioner response was pending', async () => {
    const input = await seed();
    const expected = await store.updateDatabaseInstance(input.instance.id, { status: 'PROVISIONING' });
    const expectedSecret = await store.getProjectSecret(input.project.id, 'DATABASE_URL');
    await store.upsertProjectSecret({
      projectId: input.project.id,
      key: 'DATABASE_URL',
      valueEncrypted: 'explicit-user-change',
    });
    expect(
      await store.reconcileDatabaseProvisioning({
        expected: expected!,
        binding: { expectedSecret, valueEncrypted: 'late-provision-cipher' },
      }),
    ).toBeUndefined();
    expect((await store.getProjectSecret(input.project.id, 'DATABASE_URL'))?.valueEncrypted).toBe(
      'explicit-user-change',
    );
    expect((await store.getDatabaseInstanceByProject(input.project.id))?.status).toBe('PROVISIONING');
  });

  function workScope(input: Awaited<ReturnType<typeof seed>>): RestoreWorkScope {
    return {
      instanceId: input.instance.id,
      projectId: input.project.id,
      organizationId: input.expectedOrganizationId,
      environment: input.instance.environment,
      bindingVersion: input.instance.bindingVersion ?? 0,
      targetRef: input.instance.activeTargetRef ?? null,
      ownerIncarnation: randomUUID(),
    };
  }

  it('keeps admitted work durable across a new owner and blocks cutover until explicitly settled', async () => {
    const input = await seed();
    const admission = new PrismaRestoreWorkAdmission(prisma);
    const ticket = await admission.admit(workScope(input));
    const execution = await repository.admit(input);
    await prepared(execution, 'work-debt-owner');
    await expect(new PrismaRestoreWorkAdmission(prisma).admit(workScope(input))).rejects.toMatchObject({
      code: 'RESTORE_WORK_ADMISSION_CLOSED',
    });
    await expect(repository.cutover(execution.restore.id, 'work-debt-owner')).rejects.toMatchObject({
      code: 'RESTORE_WORK_DRAIN_UNCONFIRMED',
    });
    expect((await prisma.databaseInstance.findUniqueOrThrow({ where: { id: input.instance.id } })).bindingVersion).toBe(
      0,
    );
    for (const wrong of [
      { ownerIncarnation: randomUUID() },
      { bindingVersion: 100 },
      { organizationId: randomUUID() },
    ]) {
      await expect(admission.acknowledgeSettledWork({ ...ticket, ...wrong })).rejects.toMatchObject({
        code: 'RESTORE_WORK_TICKET_MISMATCH',
      });
    }
    expect(
      await prisma.databaseRestoreAdmittedWork.count({ where: { instanceId: input.instance.id, settledAt: null } }),
    ).toBe(1);
    // This fixture has performed no external work; its ticket can be settled.
    await admission.acknowledgeSettledWork(ticket);
    await admission.acknowledgeSettledWork(ticket);
    expect(await prisma.databaseRestoreAdmittedWork.count({ where: { id: ticket.id } })).toBe(1);
    expect(await repository.cutover(execution.restore.id, 'work-debt-owner')).toMatchObject({
      appliedBindingVersion: 1,
    });
  });

  it('rejects changed scope and protects mutation and deletion while work debt exists', async () => {
    const input = await seed();
    const admission = new PrismaRestoreWorkAdmission(prisma);
    const scope = workScope(input);
    for (const wrong of [{ bindingVersion: 1 }, { targetRef: 'wrong-target' }, { organizationId: randomUUID() }]) {
      await expect(admission.admit({ ...scope, ...wrong })).rejects.toMatchObject({
        code: 'RESTORE_WORK_BINDING_CHANGED',
      });
    }
    const ticket = await admission.admit(scope);
    await expect(
      store.upsertProjectSecret({ projectId: input.project.id, key: 'DATABASE_URL', valueEncrypted: 'new' }),
    ).rejects.toMatchObject({ code: 'RESTORE_WORK_DRAIN_UNCONFIRMED' });
    await expect(prisma.databaseInstance.delete({ where: { id: input.instance.id } })).rejects.toBeDefined();
    const independent = await seed();
    const other = await admission.admit(workScope(independent));
    await admission.acknowledgeSettledWork(other);
    expect(
      await prisma.databaseRestoreAdmittedWork.count({ where: { instanceId: input.instance.id, settledAt: null } }),
    ).toBe(1);
    await admission.acknowledgeSettledWork(ticket);
  });

  it('retains the committed ticket after SIGKILL of its real admitting process', async () => {
    const input = await seed();
    const child = fork(fileURLToPath(new URL('./restore-admitted-work-child.fixture.mts', import.meta.url)), [], {
      execArgv: ['--import', 'tsx'],
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'test', DATABASE_URL: dedicatedUrl },
    });
    const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
    try {
      const ticket = await new Promise<RestoreWorkTicket>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('SYNTHETIC_ADMISSION_TIMEOUT')), 15000);
        child.once('message', (message: { ticket?: RestoreWorkTicket }) => {
          clearTimeout(timer);
          if (message.ticket) resolve(message.ticket);
          else reject(new Error('SYNTHETIC_ADMISSION_FAILED'));
        });
        child.once('error', () => {
          clearTimeout(timer);
          reject(new Error('SYNTHETIC_CHILD_FAILED'));
        });
        child.once('exit', () => {
          clearTimeout(timer);
          reject(new Error('SYNTHETIC_CHILD_EXITED'));
        });
        child.send(workScope(input));
      });
      expect(child.kill('SIGKILL')).toBe(true);
      await exited;
      expect(child.signalCode).toBe('SIGKILL');
      expect(await prisma.databaseRestoreAdmittedWork.findUnique({ where: { id: ticket.id } })).toMatchObject({
        settledAt: null,
        ownerIncarnation: ticket.ownerIncarnation,
      });
      const execution = await repository.admit(input);
      await prepared(execution, 'crash-debt-owner');
      await expect(repository.cutover(execution.restore.id, 'crash-debt-owner')).rejects.toMatchObject({
        code: 'RESTORE_WORK_DRAIN_UNCONFIRMED',
      });
      // No settlement inferred from the kill. Teardown removes only this fixture.
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await exited;
    }
  });

  async function writeRouteFixture() {
    const input = await seed();
    await store.upsertProjectSecret({
      projectId: input.project.id,
      key: 'DATABASE_URL',
      valueEncrypted: encryptJson({ value: dedicatedUrl! }),
    });
    const user = await store.createUser({
      email: `write-admission-${randomUUID()}@example.invalid`,
      passwordHash: 'disabled-fixture',
    });
    users.push(user.id);
    await store.addMember({ organizationId: input.expectedOrganizationId, userId: user.id, roleKey: 'owner' });
    await store.upsertSubscription({ organizationId: input.expectedOrganizationId, planKey: 'team', status: 'ACTIVE' });
    const session = `write-admission-${randomUUID()}`;
    await store.createSession({ userId: user.id, token: session, expiresAt: new Date(Date.now() + 60000) });
    const admission = new PrismaRestoreWorkAdmission(prisma);
    const routeApp = await buildApiApp({
      store,
      databaseWriteAdmission: admission,
      emailProvider: {
        async send() {
          throw new Error('No email in write fixture');
        },
      },
    });
    return { input, admission, routeApp, headers: { authorization: `Bearer ${session}` } };
  }

  for (const path of ['query', 'rows'] as const) {
    it(`admits the actual HTTP ${path} write before effects and rejects it after restore admission`, async () => {
      const { input, routeApp, headers } = await writeRouteFixture();
      const table = `write_admission_${randomUUID().replaceAll('-', '')}`;
      await prisma.$executeRawUnsafe(`CREATE TABLE "${table}" (value text NOT NULL)`);
      const payload =
        path === 'query'
          ? { key: 'DATABASE_URL', query: `INSERT INTO "${table}" VALUES ('written')` }
          : {
              key: 'DATABASE_URL',
              schema: 'public',
              table,
              values: [{ column: 'value', mode: 'value', value: 'written' }],
            };
      try {
        const first = await routeApp.inject({
          method: 'POST',
          url: `/projects/${input.project.id}/databases/${path}`,
          headers,
          payload,
        });
        expect(first.statusCode).toBe(200);
        expect(
          await prisma.databaseRestoreAdmittedWork.count({ where: { instanceId: input.instance.id, settledAt: null } }),
        ).toBe(1);
        expect(await prisma.$queryRawUnsafe(`SELECT value FROM "${table}"`)).toEqual([{ value: 'written' }]);
        await repository.admit(input);
        const second = await routeApp.inject({
          method: 'POST',
          url: `/projects/${input.project.id}/databases/${path}`,
          headers,
          payload,
        });
        expect(second.statusCode).toBe(409);
        expect(second.json().code).toBe('RESTORE_WORK_ADMISSION_CLOSED');
        expect(second.body).not.toContain(dedicatedUrl!);
        expect(await prisma.$queryRawUnsafe(`SELECT value FROM "${table}"`)).toEqual([{ value: 'written' }]);
      } finally {
        await routeApp.close();
        await prisma.$executeRawUnsafe(`DROP TABLE "${table}"`);
      }
    });
  }

  it('retains HTTP query debt after a real PostgreSQL error rather than settling in finally', async () => {
    const { input, routeApp, headers } = await writeRouteFixture();
    try {
      const response = await routeApp.inject({
        method: 'POST',
        url: `/projects/${input.project.id}/databases/query`,
        headers,
        payload: { key: 'DATABASE_URL', query: 'SELECT nonexistent_restore_admission_column' },
      });
      expect(response.statusCode).toBeGreaterThanOrEqual(400);
      expect(
        await prisma.databaseRestoreAdmittedWork.count({ where: { instanceId: input.instance.id, settledAt: null } }),
      ).toBe(1);
      expect(response.body).not.toContain(dedicatedUrl!);
    } finally {
      await routeApp.close();
    }
  });

  it.each([false, true])(
    'checks a selected secret under lock before SQL writes (value changed=%s)',
    async (changed) => {
      const { input, admission, routeApp, headers } = await writeRouteFixture();
      const table = `write_race_${randomUUID().replaceAll('-', '')}`;
      await prisma.$executeRawUnsafe(`CREATE TABLE "${table}" (value text NOT NULL)`);
      const realAdmission = admission.admitConnection.bind(admission);
      vi.spyOn(admission, 'admitConnection').mockImplementationOnce(async (scope, selected) => {
        await store.upsertProjectSecret({
          projectId: input.project.id,
          key: 'DATABASE_URL',
          valueEncrypted: encryptJson({
            value: changed ? `${dedicatedUrl}?application_name=changed-binding` : dedicatedUrl!,
          }),
        });
        return realAdmission(scope, selected);
      });
      try {
        const response = await routeApp.inject({
          method: 'POST',
          url: `/projects/${input.project.id}/databases/query`,
          headers,
          payload: { key: 'DATABASE_URL', query: `INSERT INTO "${table}" VALUES ('sentinel')` },
        });
        expect(response.statusCode).toBe(changed ? 409 : 200);
        if (changed) expect(response.json().code).toBe('RESTORE_WORK_CONNECTION_CHANGED');
        expect(await prisma.databaseRestoreAdmittedWork.count({ where: { instanceId: input.instance.id } })).toBe(
          changed ? 0 : 1,
        );
        expect(await prisma.$queryRawUnsafe(`SELECT value FROM "${table}"`)).toEqual(
          changed ? [] : [{ value: 'sentinel' }],
        );
        expect(response.body).not.toContain(dedicatedUrl!);
      } finally {
        await routeApp.close();
        await prisma.$executeRawUnsafe(`DROP TABLE "${table}"`);
      }
    },
  );

  it('serializes work admission with restore admission on the same scope', async () => {
    const input = await seed();
    const admission = new PrismaRestoreWorkAdmission(prisma);
    const results = await Promise.allSettled([admission.admit(workScope(input)), repository.admit(input)]);
    // A busy lock is a refusal, never admission. If both succeed, work committed
    // first and its durable ticket must still block the subsequent cutover.
    const work = results[0];
    const restore = results[1];
    expect(results.some((result) => result.status === 'fulfilled')).toBe(true);
    if (restore.status === 'fulfilled') {
      await expect(admission.admit(workScope(input))).rejects.toMatchObject({ code: 'RESTORE_WORK_ADMISSION_CLOSED' });
      if (work.status === 'fulfilled') {
        await prepared(restore.value, 'concurrent-owner');
        await expect(repository.cutover(restore.value.restore.id, 'concurrent-owner')).rejects.toMatchObject({
          code: 'RESTORE_WORK_DRAIN_UNCONFIRMED',
        });
      }
    }
    if (work.status === 'fulfilled') await admission.acknowledgeSettledWork(work.value);
  });

  it('changes binding, encrypted secret and phase atomically, rejecting stale ownership', async () => {
    const input = await seed();
    const execution = await repository.admit(input);
    await prepared(execution, 'fixture-attempt');
    await expect(repository.cutover(execution.restore.id, 'stale-attempt')).rejects.toMatchObject({
      code: 'RESTORE_ATTEMPT_STALE',
    });
    expect((await store.getProjectSecret(input.project.id, 'DATABASE_URL'))?.valueEncrypted).toBe(
      'fixture-cipher-original',
    );

    const cutover = await repository.cutover(execution.restore.id, 'fixture-attempt');
    expect(cutover).toMatchObject({ phase: 'VERIFYING', appliedBindingVersion: 1 });
    expect((await store.getDatabaseInstanceByProject(input.project.id))?.activeTargetRef).toBe(execution.targetId);
    expect((await store.getProjectSecret(input.project.id, 'DATABASE_URL'))?.valueEncrypted).toBe(
      'fixture-cipher-target',
    );
    await expect(repository.cutover(execution.restore.id, 'fixture-attempt')).rejects.toMatchObject({
      code: 'RESTORE_ATTEMPT_STALE',
    });
  });

  it('rejects a binding changed before cutover without a partial reference write', async () => {
    const input = await seed();
    const execution = await repository.admit(input);
    await prepared(execution, 'fixture-attempt');

    // Direct SQL fixture emulates an out-of-protocol writer; normal store calls are fenced.
    await prisma.projectSecret.update({
      where: { projectId_key: { projectId: input.project.id, key: 'DATABASE_URL' } },
      data: { valueEncrypted: 'external-fixture-write' },
    });
    await expect(repository.cutover(execution.restore.id, 'fixture-attempt')).rejects.toMatchObject({
      code: 'RESTORE_BINDING_CHANGED',
    });

    const current = await store.getDatabaseInstanceByProject(input.project.id);
    expect(current).toMatchObject({ bindingVersion: 0 });
    expect(current?.activeTargetRef).toBeUndefined();
    expect((await repository.get(execution.restore.id))?.phase).toBe('CUTOVER');
  });

  it.each(['cutover', 'completion'] as const)(
    'continues %s after independent ciphertext rotation but rejects a changed plaintext binding',
    async (stage) => {
      vi.stubEnv(
        'CONFIG_ENCRYPTION_KEYS',
        JSON.stringify({ fixture_old: 'restore-rotation-fixture-old', fixture_new: 'restore-rotation-fixture-new' }),
      );
      vi.stubEnv('CONFIG_ENCRYPTION_PRIMARY_KEY_ID', 'fixture_old');
      const originalValue = { value: 'postgresql://restore-source.invalid/fixture' };
      const targetValue = { value: 'postgresql://restore-target.invalid/fixture' };
      const originalEncrypted = encryptJson(originalValue);
      const targetEncrypted = encryptJson(targetValue);
      const input = await seed();
      await store.upsertProjectSecret({
        projectId: input.project.id,
        key: 'DATABASE_URL',
        valueEncrypted: originalEncrypted,
      });
      const execution = await repository.admit(input);
      const token = 'fixture-rotation-attempt';
      const scope = await prepared(execution, token, targetEncrypted);
      if (stage === 'completion') {
        const applied = await repository.cutover(execution.restore.id, token);
        expect(
          await repository.checkpoint(execution.restore.id, token, 'VERIFYING', {
            phase: 'RELEASING',
            readback: {
              ...scope,
              receiptId: 'fixture-rotation-readback',
              targetId: execution.targetId,
              bindingVersion: applied.appliedBindingVersion!,
              systemIdentifier: 'fixture-system',
              previousPoolClosed: true,
              newConnection: true,
              observedReadbackSha256: digest,
            },
            release: {
              ...scope,
              receiptId: 'fixture-rotation-release',
              targetId: execution.targetId,
              bindingVersion: applied.appliedBindingVersion!,
            },
          }),
        ).toBe(true);
      }
      const expectedValue = stage === 'cutover' ? originalValue : targetValue;
      const previousCiphertext = stage === 'cutover' ? originalEncrypted : targetEncrypted;
      vi.stubEnv('CONFIG_ENCRYPTION_PRIMARY_KEY_ID', 'fixture_new');

      // Real AES-GCM/keyring rotation happens independently for the live binding
      // and journal, as it does during a corpus sweep. Equal values have new IVs.
      const rotatedLive = reencryptJson(previousCiphertext);
      const rotatedJournal = reencryptJson(previousCiphertext);
      expect(ciphertextKeyId(previousCiphertext)).toBe('fixture_old');
      expect(ciphertextKeyId(rotatedLive)).toBe('fixture_new');
      expect(ciphertextKeyId(rotatedJournal)).toBe('fixture_new');
      expect(rotatedLive).not.toBe(rotatedJournal);
      expect(decryptJson(rotatedLive)).toEqual(expectedValue);
      expect(decryptJson(rotatedJournal)).toEqual(expectedValue);
      await prisma.databaseRestoreExecution.update({
        where: { restoreId: execution.restore.id },
        data:
          stage === 'cutover'
            ? { originalSecretEncrypted: rotatedJournal }
            : { targetConnectionEncrypted: rotatedJournal },
      });
      const secretWhere = { projectId_key: { projectId: input.project.id, key: 'DATABASE_URL' } };
      const advance = () =>
        stage === 'cutover'
          ? repository.cutover(execution.restore.id, token)
          : repository.complete(execution.restore.id, token);

      // A different valid encrypted value must still fail; tolerating every
      // ciphertext mismatch would make this witness fail before the positive case.
      await prisma.projectSecret.update({
        where: secretWhere,
        data: { valueEncrypted: encryptJson({ value: 'postgresql://unrelated-binding.invalid/fixture' }) },
      });
      await expect(advance()).rejects.toMatchObject({ code: 'RESTORE_BINDING_CHANGED' });
      expect(await repository.get(execution.restore.id)).toMatchObject({
        phase: stage === 'cutover' ? 'CUTOVER' : 'RELEASING',
        active: true,
      });
      expect(await store.getDatabaseInstanceByProject(input.project.id)).toMatchObject({
        bindingVersion: stage === 'cutover' ? 0 : 1,
      });
      await prisma.projectSecret.update({ where: secretWhere, data: { valueEncrypted: rotatedLive } });

      const advanced = await advance();
      expect(advanced).toMatchObject({
        phase: stage === 'cutover' ? 'VERIFYING' : 'COMPLETED',
        active: stage === 'cutover',
      });
      const binding = await store.getProjectSecret(input.project.id, 'DATABASE_URL');
      expect(binding?.valueEncrypted).toBe(stage === 'cutover' ? targetEncrypted : rotatedLive);
      expect(decryptJson(binding!.valueEncrypted!)).toEqual(targetValue);
    },
  );

  it('rotates the real restore corpus with a SQL compare-and-swap conflict against concurrent cutover', async () => {
    vi.stubEnv(
      'CONFIG_ENCRYPTION_KEYS',
      JSON.stringify({ fixture_old: 'restore-rotation-fixture-old', fixture_new: 'restore-rotation-fixture-new' }),
    );
    vi.stubEnv('CONFIG_ENCRYPTION_PRIMARY_KEY_ID', 'fixture_old');
    const originalValue = { value: 'postgresql://restore-source.invalid/fixture' };
    const targetValue = { value: 'postgresql://restore-target.invalid/fixture' };
    const originalEncrypted = encryptJson(originalValue);
    const targetEncrypted = encryptJson(targetValue);
    const input = await seed();
    const secret = await store.upsertProjectSecret({
      projectId: input.project.id,
      key: 'DATABASE_URL',
      valueEncrypted: originalEncrypted,
    });
    const execution = await repository.admit(input);
    const token = 'fixture-rotation-sweep-attempt';
    await prepared(execution, token, targetEncrypted);
    let cutoverCommitted = false;
    const barrierClient = prisma.$extends({
      query: {
        projectSecret: {
          async updateMany({ args, query }) {
            if (!cutoverCommitted && args.where?.id === secret.id) {
              expect(args.where.valueEncrypted).toBe(originalEncrypted);
              // The sweep already read the original ciphertext. Commit the
              // competing production transaction before its real SQL CAS write.
              await repository.cutover(execution.restore.id, token);
              cutoverCommitted = true;
              const outcome = await query(args);
              expect(outcome.count).toBe(0);
              return outcome;
            }
            return query(args);
          },
        },
      },
    });
    vi.stubEnv('CONFIG_ENCRYPTION_PRIMARY_KEY_ID', 'fixture_new');
    const first = await rotateEncryptedCorpus(barrierClient as unknown as Parameters<typeof rotateEncryptedCorpus>[0], {
      batchSize: 1,
    });
    expect(cutoverCommitted).toBe(true);
    expect(first).toMatchObject({ conflicts: 1, unreadable: 0, rotated: 2 });
    expect(first.columns).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ model: 'projectSecret', column: 'valueEncrypted', rotated: 0, conflicts: 1 }),
        expect.objectContaining({
          model: 'databaseRestoreExecution',
          column: 'originalSecretEncrypted',
          rotated: 1,
        }),
        expect.objectContaining({
          model: 'databaseRestoreExecution',
          column: 'targetConnectionEncrypted',
          rotated: 1,
        }),
      ]),
    );
    expect((await store.getProjectSecret(input.project.id, 'DATABASE_URL'))?.valueEncrypted).toBe(targetEncrypted);
    expect(await encryptionCorpusStatus(prisma as unknown as Parameters<typeof encryptionCorpusStatus>[0])).toEqual({
      fixture_old: 1,
      fixture_new: 2,
    });

    // A fresh operator sweep can now rotate the winning target connection.
    const retry = await rotateEncryptedCorpus(prisma as unknown as Parameters<typeof rotateEncryptedCorpus>[0]);
    expect(retry).toMatchObject({ conflicts: 0, unreadable: 0, rotated: 3 });
    expect(await encryptionCorpusStatus(prisma as unknown as Parameters<typeof encryptionCorpusStatus>[0])).toEqual({
      fixture_new: 3,
    });
    vi.stubEnv('CONFIG_ENCRYPTION_KEYS', JSON.stringify({ fixture_new: 'restore-rotation-fixture-new' }));
    const journal = await prisma.databaseRestoreExecution.findUniqueOrThrow({
      where: { restoreId: execution.restore.id },
    });
    const binding = await store.getProjectSecret(input.project.id, 'DATABASE_URL');
    expect(decryptJson(journal.originalSecretEncrypted)).toEqual(originalValue);
    expect(decryptJson(journal.targetConnectionEncrypted!)).toEqual(targetValue);
    expect(decryptJson(binding!.valueEncrypted!)).toEqual(targetValue);
    expect(await store.getDatabaseInstanceByProject(input.project.id)).toMatchObject({
      activeTargetRef: execution.targetId,
      bindingVersion: 1,
    });
    expect(journal.phase).toBe('VERIFYING');
  });

  it('rejects old checkpoints and failures after durable ownership changes', async () => {
    const input = await seed();
    const execution = await repository.admit(input);
    await prepared(execution, 'old-attempt');
    expect(await repository.resume(execution.restore.id, 'old-attempt', 'new-attempt')).toBeDefined();
    expect(await repository.checkpoint(execution.restore.id, 'old-attempt', 'CUTOVER', { phase: 'FAILED' })).toBe(
      false,
    );
    await repository.fail(execution.restore.id, 'old-attempt', 'LATE_ERROR');
    expect(await repository.get(execution.restore.id)).toMatchObject({
      runnerToken: 'new-attempt',
      phase: 'CUTOVER',
      active: true,
    });
  });

  it('blocks cutover after two takeovers until every durable predecessor has been excluded', async () => {
    const input = await seed();
    const execution = await repository.admit(input);
    await prepared(execution, 'attempt-a');
    await repository.resume(execution.restore.id, 'attempt-a', 'attempt-b');
    // Emulate process death after ownership commit, before any fence call.
    await repository.resume(execution.restore.id, 'attempt-b', 'attempt-c');

    const reconnected = new PrismaDatabaseRestoreRepository(prisma);
    await expect(reconnected.cutover(execution.restore.id, 'attempt-c')).rejects.toMatchObject({
      code: 'RESTORE_FENCE_UNCONFIRMED',
    });
    expect(await reconnected.checkpoint(execution.restore.id, 'attempt-c', 'CUTOVER', { phase: 'VERIFYING' })).toBe(
      false,
    );
    expect(await reconnected.acknowledgeFence(execution.restore.id, 'attempt-b', 'attempt-a')).toBe(false);
    expect(await reconnected.acknowledgeFence(execution.restore.id, 'attempt-c', 'attempt-a')).toBe(true);
    await expect(reconnected.cutover(execution.restore.id, 'attempt-c')).rejects.toMatchObject({
      code: 'RESTORE_FENCE_UNCONFIRMED',
    });
    expect((await reconnected.get(execution.restore.id))?.pendingFenceTokens).toEqual(['attempt-b']);
    expect(await reconnected.acknowledgeFence(execution.restore.id, 'attempt-c', 'attempt-b')).toBe(true);
    // An acknowledgement can be repeated after losing its response.
    expect(await reconnected.acknowledgeFence(execution.restore.id, 'attempt-c', 'attempt-b')).toBe(true);
    expect(await reconnected.cutover(execution.restore.id, 'attempt-c')).toMatchObject({
      phase: 'VERIFYING',
      appliedBindingVersion: 1,
      pendingFenceTokens: [],
    });
  });

  it('serializes concurrent acknowledgements of A and B by owner C without losing either acknowledgement', async () => {
    const input = await seed();
    const execution = await repository.admit(input);
    const id = execution.restore.id;
    await prepared(execution, 'attempt-origin');
    await repository.resume(id, 'attempt-origin', 'attempt-a');
    await repository.resume(id, 'attempt-a', 'attempt-b');
    await repository.resume(id, 'attempt-b', 'attempt-c');

    expect(
      await queuedJournalMutations(
        id,
        (candidate) => candidate.acknowledgeFence(id, 'attempt-c', 'attempt-a'),
        (candidate) => candidate.acknowledgeFence(id, 'attempt-c', 'attempt-b'),
      ),
    ).toEqual([true, true]);
    expect(await repository.get(id)).toMatchObject({
      runnerToken: 'attempt-c',
      pendingFenceTokens: ['attempt-origin'],
      phase: 'CUTOVER',
      active: true,
    });
    expect(await repository.acknowledgeFence(id, 'attempt-b', 'attempt-a')).toBe(false);
    // Acknowledging A/B must neither resurrect their debts nor erase a third,
    // still unconfirmed predecessor.
    await expect(repository.cutover(id, 'attempt-c')).rejects.toMatchObject({
      code: 'RESTORE_FENCE_UNCONFIRMED',
    });
    expect(await repository.acknowledgeFence(id, 'attempt-c', 'attempt-origin')).toBe(true);
    expect(await repository.cutover(id, 'attempt-c')).toMatchObject({
      phase: 'VERIFYING',
      appliedBindingVersion: 1,
    });
  });

  it.each(['acknowledge', 'resume'] as const)(
    'does not resurrect acknowledged debt when acknowledgement races takeover, %s queued first',
    async (first) => {
      const execution = await repository.admit(await seed());
      const id = execution.restore.id;
      await prepared(execution, 'attempt-a');
      await repository.resume(id, 'attempt-a', 'attempt-b');

      const acknowledge = (candidate: PrismaDatabaseRestoreRepository) =>
        candidate.acknowledgeFence(id, 'attempt-b', 'attempt-a');
      const resume = (candidate: PrismaDatabaseRestoreRepository) => candidate.resume(id, 'attempt-b', 'attempt-c');

      if (first === 'acknowledge') {
        const [acknowledged, resumed] = await queuedJournalMutations(id, acknowledge, resume);
        expect(acknowledged).toBe(true);
        expect(resumed).toMatchObject({ runnerToken: 'attempt-c', pendingFenceTokens: ['attempt-b'] });
      } else {
        const [resumed, acknowledged] = await queuedJournalMutations(id, resume, acknowledge);
        expect(resumed).toMatchObject({ runnerToken: 'attempt-c', pendingFenceTokens: ['attempt-a', 'attempt-b'] });
        expect(acknowledged).toBe(false);
      }

      // A fresh repository observes durable debt, not an in-process cache.
      const fresh = new PrismaDatabaseRestoreRepository(prisma);
      expect((await fresh.get(id))?.pendingFenceTokens).toEqual(
        first === 'acknowledge' ? ['attempt-b'] : ['attempt-a', 'attempt-b'],
      );
      await expect(fresh.cutover(id, 'attempt-c')).rejects.toMatchObject({ code: 'RESTORE_FENCE_UNCONFIRMED' });
    },
  );

  it.each(['fail', 'resume'] as const)(
    'preserves ownership and exclusion debt when fail(A) races resume(A to B), %s queued first',
    async (firstMutation) => {
      const input = await seed();
      const execution = await repository.admit(input);
      const id = execution.restore.id;
      await repository.claim(id, 'attempt-a');
      const fail = (candidate: PrismaDatabaseRestoreRepository) =>
        candidate.fail(id, 'attempt-a', 'RESTORE_ARCHIVE_INVALID');
      const resume = (candidate: PrismaDatabaseRestoreRepository) => candidate.resume(id, 'attempt-a', 'attempt-b');

      if (firstMutation === 'fail') {
        const [, resumed] = await queuedJournalMutations(id, fail, resume);
        expect(resumed).toBeUndefined();
        expect(await repository.get(id)).toMatchObject({
          phase: 'FAILED',
          active: false,
          runnerToken: undefined,
          pendingFenceTokens: [],
          restore: { status: 'FAILED' },
        });
        expect(await repository.acknowledgeFence(id, 'attempt-a', 'unrelated')).toBe(false);
      } else {
        const [resumed] = await queuedJournalMutations(id, resume, fail);
        expect(resumed).toMatchObject({ runnerToken: 'attempt-b', pendingFenceTokens: ['attempt-a'] });
        expect(await repository.get(id)).toMatchObject({
          phase: 'PENDING',
          active: true,
          runnerToken: 'attempt-b',
          pendingFenceTokens: ['attempt-a'],
          restore: { status: 'RUNNING' },
        });
        expect(await repository.checkpoint(id, 'attempt-b', 'PENDING', { phase: 'VALIDATING' })).toBe(false);
        await expect(repository.admit(input)).rejects.toMatchObject({ code: 'RESTORE_ALREADY_RUNNING' });
      }

      // Neither serialization may change the live binding or its source secret.
      expect(await store.getDatabaseInstanceByProject(input.project.id)).toMatchObject({ bindingVersion: 0 });
      expect((await store.getProjectSecret(input.project.id, 'DATABASE_URL'))?.valueEncrypted).toBe(
        'fixture-cipher-original',
      );
    },
  );

  it('retains all debt and the original resume phase across repeated fence failures', async () => {
    const input = await seed();
    const execution = await repository.admit(input);
    await repository.claim(execution.restore.id, 'attempt-a');
    await repository.resume(execution.restore.id, 'attempt-a', 'attempt-b');
    await repository.fail(execution.restore.id, 'attempt-b', 'RESTORE_FENCE_UNCONFIRMED');
    await repository.fail(execution.restore.id, 'attempt-b', 'RESTORE_FENCE_UNCONFIRMED');

    const recovered = await new PrismaDatabaseRestoreRepository(prisma).resume(
      execution.restore.id,
      'attempt-b',
      'attempt-c',
    );
    expect(recovered).toMatchObject({
      phase: 'PENDING',
      runnerToken: 'attempt-c',
      pendingFenceTokens: ['attempt-a', 'attempt-b'],
    });
    // Even a normally safe validation error cannot release unconfirmed debt.
    await repository.fail(execution.restore.id, 'attempt-c', 'RESTORE_ARCHIVE_INVALID');
    expect(await repository.get(execution.restore.id)).toMatchObject({
      phase: 'RECOVERY_REQUIRED',
      resumePhase: 'PENDING',
      active: true,
      pendingFenceTokens: ['attempt-a', 'attempt-b'],
    });
    await expect(repository.admit(input)).rejects.toMatchObject({ code: 'RESTORE_ALREADY_RUNNING' });
  });

  it('cannot complete an applied binding while a recovery predecessor remains unconfirmed', async () => {
    const input = await seed();
    const execution = await repository.admit(input);
    await prepared(execution, 'attempt-a');
    const applied = await repository.cutover(execution.restore.id, 'attempt-a');
    const scope: RestoreScope = {
      operationId: execution.restore.id,
      instanceId: execution.instance.id,
      projectId: execution.instance.projectId,
      organizationId: execution.instance.organizationId,
      environment: execution.instance.environment,
      attemptToken: 'attempt-a',
    };
    expect(
      await repository.checkpoint(execution.restore.id, 'attempt-a', 'VERIFYING', {
        phase: 'RELEASING',
        readback: {
          ...scope,
          receiptId: 'fixture-readback',
          targetId: execution.targetId,
          bindingVersion: applied.appliedBindingVersion!,
          systemIdentifier: 'fixture-system',
          previousPoolClosed: true,
          newConnection: true,
          observedReadbackSha256: digest,
        },
        release: {
          ...scope,
          receiptId: 'fixture-release',
          targetId: execution.targetId,
          bindingVersion: applied.appliedBindingVersion!,
        },
      }),
    ).toBe(true);
    await repository.resume(execution.restore.id, 'attempt-a', 'attempt-b');
    await expect(repository.complete(execution.restore.id, 'attempt-b')).rejects.toMatchObject({
      code: 'RESTORE_FENCE_UNCONFIRMED',
    });
    expect(await repository.acknowledgeFence(execution.restore.id, 'attempt-b', 'attempt-b')).toBe(false);
    expect((await repository.get(execution.restore.id))?.active).toBe(true);
    expect(await repository.acknowledgeFence(execution.restore.id, 'attempt-b', 'attempt-a')).toBe(true);
    expect(await repository.complete(execution.restore.id, 'attempt-b')).toMatchObject({
      phase: 'COMPLETED',
      active: false,
    });
  });

  it('prevents a legacy writer from completing or failing a coordinated restore', async () => {
    const input = await seed();
    const execution = await repository.admit(input);

    for (const status of ['FAILED', 'COMPLETED'] as const) {
      expect(await store.updateDatabaseRestore(execution.restore.id, { status })).toBeUndefined();
    }
    expect((await store.listDatabaseRestores(input.instance.id))[0]).toMatchObject({
      status: 'PENDING',
      phase: 'PENDING',
      applicationCutoverVerified: false,
    });
    expect(await store.listPendingDatabaseRestores()).not.toContainEqual(
      expect.objectContaining({ id: execution.restore.id }),
    );
  });

  it('keeps completion unverified until readback and release receipts are durable', async () => {
    const input = await seed();

    // A legacy request captured this state before another request activated it.
    const staleProvisioning = await store.updateDatabaseInstance(input.instance.id, { status: 'PROVISIONING' });
    const staleSecret = await store.getProjectSecret(input.project.id, 'DATABASE_URL');
    await store.reconcileDatabaseProvisioning({
      expected: staleProvisioning!,
      binding: { expectedSecret: staleSecret, valueEncrypted: 'fixture-cipher-original' },
    });

    const execution = await repository.admit(input);
    const scope = await prepared(execution, 'fixture-attempt');
    await repository.cutover(execution.restore.id, 'fixture-attempt');
    expect(
      await repository.checkpoint(execution.restore.id, 'fixture-attempt', 'VERIFYING', {
        phase: 'RELEASING',
        readback: {
          ...scope,
          receiptId: 'fixture-readback',
          targetId: execution.targetId,
          bindingVersion: 1,
          systemIdentifier: 'fixture-system',
          previousPoolClosed: true,
          newConnection: true,
          observedReadbackSha256: digest,
        },
      }),
    ).toBe(true);
    await expect(repository.complete(execution.restore.id, 'fixture-attempt')).rejects.toMatchObject({
      code: 'RESTORE_BINDING_CHANGED',
    });
    expect((await store.listDatabaseRestores(input.instance.id))[0]).toMatchObject({
      status: 'RUNNING',
      applicationCutoverVerified: false,
    });
    expect(
      await repository.checkpoint(execution.restore.id, 'fixture-attempt', 'RELEASING', {
        phase: 'RELEASING',
        release: { ...scope, receiptId: 'fixture-release', targetId: execution.targetId, bindingVersion: 1 },
      }),
    ).toBe(true);
    expect(await repository.complete(execution.restore.id, 'fixture-attempt')).toMatchObject({
      phase: 'COMPLETED',
      active: false,
    });
    expect((await store.listDatabaseRestores(input.instance.id))[0]).toMatchObject({
      status: 'COMPLETED',
      applicationCutoverVerified: true,
    });

    /*
     * Two old HTTP continuations arrive after the lock has been released.
     * Neither old GET binding nor old POST status may overwrite the new target.
     */
    expect(
      await store.reconcileDatabaseProvisioning({
        expected: staleProvisioning!,
        binding: { expectedSecret: staleSecret, valueEncrypted: 'late-old-cluster-cipher' },
      }),
    ).toBeUndefined();
    expect(await store.reconcileDatabaseProvisioning({ expected: staleProvisioning! })).toBeUndefined();
    expect(await store.getDatabaseInstanceByProject(input.project.id)).toMatchObject({
      status: 'ACTIVE',
      activeTargetRef: execution.targetId,
      bindingVersion: 1,
    });
    expect((await store.getProjectSecret(input.project.id, 'DATABASE_URL'))?.valueEncrypted).toBe(
      'fixture-cipher-target',
    );

    for (const mutation of [
      () => store.prepareProjectDeletion(input.project.id, input.project.organizationId),
      () => store.hardDeleteProject(input.project.id),
      () => store.transferProject({ projectId: input.project.id, targetOrganizationId: input.project.organizationId }),
    ]) {
      await expect(mutation()).rejects.toMatchObject({
        code: 'RESTORE_TARGET_LIFECYCLE_UNAVAILABLE',
        statusCode: 503,
      });
    }
    await expect(
      store.createDatabaseSnapshot({ databaseInstanceId: input.instance.id, kind: 'manual' }),
    ).rejects.toMatchObject({ code: 'RESTORE_BACKUP_TARGET_UNAVAILABLE', statusCode: 503 });
    expect(await prisma.databaseSnapshot.count({ where: { databaseInstanceId: input.instance.id } })).toBe(0);
    await expect(
      store.upsertProjectSecret({
        projectId: input.project.id,
        key: 'DATABASE_URL',
        valueEncrypted: 'later-explicit-fixture-change',
      }),
    ).resolves.toBeDefined();
  });
});
