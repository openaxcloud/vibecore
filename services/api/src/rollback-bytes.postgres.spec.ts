import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApiApp } from './app.js';
import { snapshotStaticBuild, computeStaticSnapshotDigest, staticDeploymentSnapshotDir } from './deployments.js';
import { PrismaApiStore } from './prisma-store.js';
import { LocalProjectStorage } from './project-storage.js';

let onCopy: ((id: string) => Promise<void>) | undefined;
let afterCopy: ((id: string) => Promise<void>) | undefined;
vi.mock('./deployments.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./deployments.js')>();
  return {
    ...real,
    restoreStaticSnapshotInto: async (from: string, to: string) => {
      await onCopy?.(to);

      const copied = await real.restoreStaticSnapshotInto(from, to);
      await afterCopy?.(to);

      return copied;
    },
  };
});

const target = process.env.RESTORE_TEST_DATABASE_URL;

describe.skipIf(!target)('static rollback integrity on disposable PostgreSQL 16', () => {
  let store: PrismaApiStore;
  let observer: PrismaApiStore;
  let app: Awaited<ReturnType<typeof buildApiApp>>;
  let directory: string;

  const storage = new LocalProjectStorage();
  const mailbox = new Map<string, string>();

  function mailToken(email: string, path: string) {
    const link = mailbox
      .get(email)
      ?.split(/\s+/)
      .find((word) => word.startsWith('http://127.0.0.1:5173/' + path + '?'));
    expect(Boolean(link)).toBe(true);

    return new URL(link!).searchParams.get('token')!;
  }

  beforeAll(async () => {
    const url = new URL(target!);
    const suffix = /^\/vibecore_restore_ci_([0-9a-f]+)$/.exec(url.pathname)?.[1];

    if (
      !suffix ||
      target !== process.env.DATABASE_URL ||
      process.env.CI !== 'true' ||
      url.hostname !== '127.0.0.1' ||
      url.port !== '55432' ||
      url.search ||
      url.hash
    ) {
      throw new Error('Expected the database owned by the local Production CI recipe');
    }

    store = new PrismaApiStore();
    observer = new PrismaApiStore();

    const [identity] = await observer.prisma.$queryRaw<Array<{ version: number; marker: string }>>`
      SELECT current_setting('server_version_num')::int / 10000 AS version,
             shobj_description(oid, 'pg_database') AS marker FROM pg_database WHERE datname = current_database()
    `;
    expect(identity).toEqual({ version: 16, marker: 'restore-ci-' + suffix });

    directory = await mkdtemp(join(tmpdir(), 'owner-project-'));
    vi.stubEnv('PROJECT_STORAGE_DIR', directory);
    vi.stubEnv('APP_PUBLIC_URL', 'http://127.0.0.1:5173');
  });

  beforeEach(async () => {
    app = await buildApiApp({
      store,
      projectStorage: storage,
      emailProvider: {
        send: async (message) => {
          mailbox.set(message.to, message.text);
        },
      },
      loggerStream: { write: vi.fn() },
    });
  });

  afterEach(async () => {
    await app?.close();
    mailbox.clear();
  });

  afterAll(async () => {
    await observer?.prisma.$disconnect();
    await store?.prisma.$disconnect();
    vi.unstubAllEnvs();

    if (directory) {
      await rm(directory, { recursive: true, force: true });
    }
  });

  function request(method: 'GET' | 'POST' | 'PATCH', url: string, token?: string, payload?: Record<string, unknown>) {
    return app.inject({ method, url, headers: token ? { authorization: 'Bearer ' + token } : {}, payload });
  }

  async function register() {
    const email = randomUUID() + '@example.test';
    const password = 'Synthetic-only-password-123';
    const response = await request('POST', '/auth/register', undefined, { name: 'Fixture', email, password });
    expect(response.statusCode).toBe(201);

    const { user, token, organization } = response.json();
    const verificationToken = mailToken(email, 'verify-email');
    expect((await request('POST', '/auth/verify-email', undefined, { token: verificationToken })).statusCode).toBe(200);

    return { email, password, id: user.id as string, token: token as string, org: organization.id as string };
  }

  it('publishes rewritten bytes only after durable manifest commit', async () => {
    const owner = await register();
    await store.upsertSubscription({ organizationId: owner.org, planKey: 'team', status: 'ACTIVE' });

    const project = await store.createProject({ organizationId: owner.org, name: 'Fixture', slug: randomUUID() });
    vi.stubEnv('STATIC_DEPLOY_STORAGE_DIR', directory + '/artifacts');
    vi.stubEnv('PREVIEW_DOMAIN', '');

    const host = await app.listen({ host: '127.0.0.1', port: 0 });
    vi.stubEnv('STATIC_DEPLOY_BASE_URL', host);
    vi.stubEnv('DEPLOYMENT_ACCESS_ACTIVATION_ENABLED', '1');

    let locale = 'en';

    const post = (path: string, body: object) =>
      fetch(host + path, {
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + owner.token,
          'content-type': 'application/json',
          'accept-language': locale,
        },
        body: JSON.stringify(body),
      });

    const releases: Array<{ id: string }> = [];

    for (const [index, marker] of ['A', 'B'].entries()) {
      const d = await store.createDeployment({
        projectId: project.id,
        provider: 'static',
        status: 'READY',
        environment: 'production',
      });

      const output = await mkdtemp(join(directory, 'build-'));
      await writeFile(join(output, 'index.html'), '<p>' + marker + '</p><script src="/asset.js"></script>');
      await snapshotStaticBuild(d.id, output);

      const digest = (await computeStaticSnapshotDigest(d.id))!;
      await store.createReleaseManifest({
        projectId: project.id,
        deploymentId: d.id,
        version: index + 1,
        environment: 'production',
        provider: 'static',
        artifactRef: 'static-deployments/' + d.id,
        artifactKind: 'static-snapshot',
        artifactDigest: digest,
      });
      releases.push(d);
    }

    const route = '/projects/' + project.id + '/deployments/';
    expect(
      (await post(route + releases[1].id + '/access', { mode: 'password', password: 'synthetic-pass' })).status,
    ).toBe(200);

    const rollback = () => post(route + 'rollback-to-previous', { environment: 'production' });

    let destination = '';
    let partialStatus = 0;

    for (const fault of ['copy', 'digest', 'changed', 'manifest', 'policy', 'success']) {
      locale = fault === 'copy' ? 'fr' : 'en';

      onCopy = async (id) => {
        destination = id;

        if (fault === 'copy') {
          await mkdir(staticDeploymentSnapshotDir(id), { recursive: true });
          await writeFile(join(staticDeploymentSnapshotDir(id), 'index.html'), 'partial');
          partialStatus = (await fetch(host + '/static-deployments/' + id + '/index.html')).status;
          throw new Error('synthetic copy failure');
        }
      };

      afterCopy = async (id) => {
        if (fault === 'digest') {
          await rm(staticDeploymentSnapshotDir(id), { recursive: true });
        }

        if (fault === 'policy') {
          expect(
            (await post(route + releases[1].id + '/access', { mode: 'password', password: 'synthetic-rotated' }))
              .status,
          ).toBe(200);
        }

        if (fault === 'changed') {
          await writeFile(join(staticDeploymentSnapshotDir(id), 'index.html'), 'unexpected bytes');
        }
      };

      // An immutable manifest version collision/error must roll back READY.
      const constraint = 'rollback_' + randomUUID().replaceAll('-', '');

      if (!/^[a-zA-Z0-9_-]+$/.test(project.id)) {
        throw new Error('Unexpected synthetic project ID');
      }

      if (fault === 'manifest') {
        await observer.prisma.$executeRawUnsafe(
          `ALTER TABLE "ReleaseManifest" ADD CONSTRAINT ${constraint} CHECK ("projectId" <> '${project.id}' OR version < 3) NOT VALID`,
        );
      }

      const response = await rollback();

      if (fault === 'manifest') {
        await observer.prisma.$executeRawUnsafe(`ALTER TABLE "ReleaseManifest" DROP CONSTRAINT ${constraint}`);
      }

      const row = await observer.getDeployment(project.id, destination);
      const history = await observer.listReleaseManifests(project.id, 'production');
      const path = '/static-deployments/' + destination;

      if (fault !== 'success') {
        expect(response.ok).toBe(false);
        expect(await response.json()).toMatchObject({
          error:
            locale === 'fr' ? 'Le retour arrière n’a pas pu être effectué.' : 'The rollback could not be completed.',
          code: 'ROLLBACK_RESTORE_FAILED',
        });

        const panel = await fetch(host + route + destination, {
          headers: { authorization: 'Bearer ' + owner.token, 'accept-language': locale },
        });
        expect(panel.status).toBe(200);
        expect(
          ((await panel.json()) as { deployment: { logs: Array<{ message: string }> } }).deployment.logs.at(-1)
            ?.message,
        ).toBe(locale === 'fr' ? 'La restauration du retour arrière a échoué.' : 'Rollback restore failed.');

        if (fault === 'copy') {
          expect(partialStatus).toBe(404);
        }

        expect(row?.status).toBe('FAILED');
        expect((await fetch(host + path + '/index.html')).status).toBe(404);
        expect(history).toHaveLength(2);
      } else {
        expect(response.status).toBe(201);
        expect(row?.status).toBe('READY');
        expect(history[0].artifactDigest).toBe(await computeStaticSnapshotDigest(destination));
        expect(history[0].artifactDigest).not.toBe(history[2].artifactDigest);
        expect((await fetch(host + path + '/index.html')).status).toBe(401);
        expect((await post(path + '/__access', { password: 'synthetic-pass' })).status).toBe(401);

        const unlock = await post(path + '/__access', { password: 'synthetic-rotated' });
        const cookie = unlock.headers.get('set-cookie')!.split(';')[0];
        const html = await fetch(host + path + '/index.html', { headers: { cookie } });
        expect(html.status).toBe(200);

        const text = await html.text();
        expect(text).toContain('<p>A</p>');
        expect(text).toContain(path + '/asset.js');
      }
    }
  });
});
