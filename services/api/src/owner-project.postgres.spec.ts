import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApiApp } from './app.js';
import { PrismaApiStore } from './prisma-store.js';
import { LocalProjectStorage } from './project-storage.js';

const target = process.env.RESTORE_TEST_DATABASE_URL;

describe.skipIf(!target)('owner projects and membership on disposable PostgreSQL 16', () => {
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

  it.each(['github', 'google'])('reopens the first workspace after the %s profile email changes', async (provider) => {
    let subject = randomUUID();
    let verified: boolean | undefined = true;
    let verifiedAddress: string | null | undefined;

    let email = subject + '@example.test';

    const codeSet = new Set<string>();
    const profiles = new Map<string, { id: string; email: string; name: string; email_verified?: boolean }>();

    const upstream = createServer(async (req, res) => {
      res.setHeader('Content-Type', 'application/json');

      if (req.url === '/token') {
        const chunks = [];

        for await (const chunk of req) {
          chunks.push(chunk);
        }

        const code = new URLSearchParams(Buffer.concat(chunks).toString()).get('code');

        if (code && codeSet.delete(code)) {
          res.end(JSON.stringify({ access_token: code }));
          return;
        }

        res.writeHead(400);
      } else if (req.url === '/profile/emails') {
        const profile = profiles.get(req.headers.authorization?.slice(7) ?? '');
        const address = verifiedAddress === undefined ? profile?.email : verifiedAddress;
        res.end(JSON.stringify([{ primary: true, verified: Boolean(address), email: address ?? profile?.email }]));

        return;
      } else if (req.url === '/profile') {
        res.end(JSON.stringify(profiles.get(req.headers.authorization?.slice(7) ?? '')));
        return;
      }

      res.end('{}');
    });
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));

    try {
      const address = upstream.address();

      if (!address || typeof address === 'string') {
        throw new Error('missing loopback listener');
      }

      const issuer = 'http://127.0.0.1:' + address.port;
      const api = await app.listen({ host: '127.0.0.1', port: 0 });

      for (const [key, value] of Object.entries({
        CLIENT_ID: 'fixture',
        CLIENT_SECRET: 'fixture',
        TOKEN_URL: issuer + '/token',
        USERINFO_URL: issuer + '/profile',
        OAUTH_AUTHORIZATION_URL: issuer + '/authorize',
        REDIRECT_URI: 'https://app.example.invalid/auth/oauth/' + provider + '/callback',
      })) {
        vi.stubEnv(provider.toUpperCase() + '_' + key, value);
      }

      async function exchange(expectedStatus = 200, profileEmail = email) {
        const start = await fetch(api + '/auth/oauth/' + provider + '/start');
        const { authorizationUrl } = (await start.json()) as { authorizationUrl: string };
        const parameters = new URL(authorizationUrl).searchParams;
        expect(parameters.get('redirect_uri')).toBe('https://app.example.invalid/auth/oauth/' + provider + '/callback');

        const state = parameters.get('state');
        const code = randomUUID();
        codeSet.add(code);
        profiles.set(code, { id: subject, email: profileEmail, name: 'Fixture', email_verified: verified });

        const callback = (returnedState = state) =>
          fetch(api + '/auth/oauth/' + provider + '/callback', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ code, state: returnedState }),
          });

        const badState = await callback('invalid');
        expect(badState.status).toBe(401);
        expect(badState.headers.get('set-cookie')).toBeNull();

        const response = await callback();
        expect(response.status).toBe(expectedStatus);

        if (expectedStatus !== 200) {
          expect(response.headers.get('set-cookie')).toBeNull();
          expect(await response.clone().json()).not.toHaveProperty('token');
        }

        const replay = await callback();
        expect(replay.status).toBe(401);
        expect(replay.headers.get('set-cookie')).toBeNull();

        return (await response.json()) as { token: string; user: { id: string } };
      }

      const [first, concurrent] = await Promise.all([exchange(), exchange(200, randomUUID() + '@example.test')]);
      expect(concurrent.user.id).toBe(first.user.id);

      const orgs = await request('GET', '/orgs', first.token);
      const org = orgs.json().organizations[0].id;
      const created = await request('POST', '/orgs/' + org + '/projects', first.token, { name: 'Test project' });
      expect(created.statusCode).toBe(201);

      const path = '/projects/' + created.json().project.id + '/workspaces';
      const workspace = await request('POST', path, first.token, { name: 'Fixture workspace' });
      expect(workspace.statusCode).toBe(201);

      const other = await register();
      email = other.email;

      const next = await exchange();
      expect(next.user.id).toBe(first.user.id);

      verified = undefined;

      if (provider === 'google') {
        await exchange(401);
      } else {
        expect((await exchange()).user.id).toBe(first.user.id);
      }

      verified = true;

      const lookup = vi.spyOn(store, 'findUserById').mockResolvedValueOnce(undefined);

      try {
        await exchange(409);
      } finally {
        lookup.mockRestore();
      }

      const reopened = await request('GET', path, next.token);
      expect(reopened.statusCode).toBe(200);
      expect(reopened.json().workspaces).toContainEqual(expect.objectContaining({ id: workspace.json().workspace.id }));
      expect((await observer.findUserByEmail(email))?.id).toBe(other.id);
      subject = randomUUID();
      verified = false;
      await exchange(401);
      expect(await observer.findOAuthConnectionByExternalId(provider, subject)).toBeNull();
      verified = undefined;

      if (provider === 'github') {
        verifiedAddress = null;
        await exchange(400);
        verifiedAddress = first.user.id + '@example.test';
        expect((await exchange()).user.id).not.toBe(other.id);
        subject = randomUUID();
        verifiedAddress = undefined;
      } else {
        await exchange(401);
      }

      verified = true;
      expect((await exchange()).user.id).toBe(other.id);
    } finally {
      await new Promise<void>((resolve) => upstream.close(() => resolve()));
    }
  });

  it('keeps a single owner for simultaneous social identity claims', async () => {
    const a = await register();
    const b = await register();
    const externalId = randomUUID();

    const claim = (client: PrismaApiStore, userId: string) =>
      client.upsertOAuthConnection({ provider: 'github', externalId, userId, accessToken: 'fixture' });

    const results = await Promise.allSettled([claim(store, a.id), claim(observer, b.id)]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((result) => result.status === 'rejected')).toMatchObject({
      reason: { statusCode: 409, code: 'OAUTH_ALREADY_LINKED' },
    });

    const owner = (await observer.findOAuthConnectionByExternalId('github', externalId))!.userId;
    await expect(claim(store, owner)).resolves.toMatchObject({ userId: owner });
  });

  async function zipFixture(limit = 1) {
    const owner = await register();
    await store.createQuotaOverride({ organizationId: owner.org, key: 'projects.count', limit, reason: 'fixture' });

    const ids = async () =>
      (await observer.prisma.project.findMany({ where: { organizationId: owner.org }, select: { id: true } })).map(
        ({ id }) => id,
      );
    const upload = async (text: string) => {
      const zip = new JSZip();
      zip.file('notes.txt', text);

      return request('POST', '/orgs/' + owner.org + '/projects/import/zip', owner.token, {
        name: 'Same archive name',
        zipBase64: await zip.generateAsync({ type: 'base64' }),
      });
    };
    const check = async (id: string, text: string) => {
      expect(await ids()).toContain(id);
      expect(await readFile(join(directory, id, 'notes.txt'), 'utf8')).toBe(text);
      expect((await observer.getProjectIdeState(id))?.state).toMatchObject({
        files: { entries: [expect.objectContaining({ path: 'notes.txt' })] },
      });
    };

    return { ids, upload, check };
  }

  it('does not publish partial ZIP writes, consume quota or change the prior project on retry', async () => {
    const { ids, upload, check } = await zipFixture(2);
    const prior = await upload('original');
    expect(prior.statusCode).toBe(201);

    const first = prior.json().project.id;
    const write = storage.writeFiles.bind(storage);

    const failure = vi.spyOn(storage, 'writeFiles').mockImplementationOnce(async (id, files) => {
      await write(id, files);
      throw Object.assign(new Error('disk full fixture'), { code: 'ENOSPC' });
    });

    try {
      const refused = await upload('incomplete');
      expect(refused.statusCode).toBe(500);
      expect(failure).toHaveBeenCalledTimes(1);

      const staged = failure.mock.calls[0][0];
      expect(staged).not.toBe(first);
      expect(await ids()).toEqual([first]);
      expect(await observer.getProjectIdeState(staged)).toBeUndefined();
      await expect(stat(join(directory, staged))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      failure.mockRestore();
    }

    const retried = await upload('retried');
    expect(retried.statusCode).toBe(201);
    expect(await ids()).toHaveLength(2);
    await check(first, 'original');
    await check(retried.json().project.id, 'retried');
  });

  it('rolls back the project and discards staged ZIP files when the initial manifest fails', async () => {
    const { ids, upload } = await zipFixture();
    const manifest = vi.spyOn(store, 'upsertProjectIdeState').mockRejectedValueOnce(new Error('manifest refused'));

    try {
      expect((await upload('incomplete')).statusCode).toBe(500);
      expect(manifest).toHaveBeenCalledTimes(1);

      const { projectId } = manifest.mock.calls[0][0];
      expect(await ids()).toEqual([]);
      expect(await observer.getProjectIdeState(projectId)).toBeUndefined();
      await expect(stat(join(directory, projectId))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      manifest.mockRestore();
    }
  });

  it('keeps only the winning ZIP and manifest when two imports race for one slot', async () => {
    const { ids, upload, check } = await zipFixture();
    const attempts = vi.spyOn(storage, 'writeFiles');

    try {
      const responses = await Promise.all([upload('one'), upload('two')]);
      expect(responses.map((r) => r.statusCode).sort()).toEqual([201, 429]);

      const winner = responses.findIndex((r) => r.statusCode === 201);
      const id = responses[winner].json().project.id;
      expect(await ids()).toEqual([id]);
      await check(id, winner === 0 ? 'one' : 'two');

      for (const [attempt] of attempts.mock.calls) {
        if (attempt !== id) {
          await expect(stat(join(directory, attempt))).rejects.toMatchObject({ code: 'ENOENT' });
        }
      }
    } finally {
      attempts.mockRestore();
    }
  });

  it('preserves the committed ZIP if the transaction acknowledgement is lost', async () => {
    const { ids, upload, check } = await zipFixture();
    const create = store.createImportedProject.bind(store);

    const ack = vi.spyOn(store, 'createImportedProject').mockImplementationOnce(async (...args) => {
      await create(...args);
      throw new Error('acknowledgement lost');
    });

    try {
      expect((await upload('committed')).statusCode).toBe(500);
      expect(ack).toHaveBeenCalledTimes(1);
      expect(await ids()).toHaveLength(1);
      await check(ack.mock.calls[0][0].id, 'committed');
    } finally {
      ack.mockRestore();
    }
  });

  async function attemptFixture(limit = 4) {
    const owner = await register();
    await store.createQuotaOverride({ organizationId: owner.org, key: 'projects.count', limit, reason: 'retry' });

    const zip = new JSZip();
    zip.file('notes.txt', 'first');

    const body = {
      name: 'Atelier',
      attemptId: randomUUID().replaceAll('-', ''),
      zipBase64: await zip.generateAsync({ type: 'base64' }),
    };
    const upload = (changes = {}, token = owner.token, org = owner.org) =>
      request('POST', '/orgs/' + org + '/projects/import/zip', token, { ...body, ...changes });

    const count = () => observer.prisma.project.count({ where: { organizationId: owner.org } });

    return { upload, owner, count, body };
  }

  it('serializes matching ZIP retries across requests and replays the winner at quota', async () => {
    const { upload, count, owner, body } = await attemptFixture(1);
    const responses = await Promise.all([upload(), upload()]);
    expect(responses.map((response) => response.statusCode).sort()).toEqual([200, 201]);

    const id = responses[0].json().project.id;
    expect(responses[1].json().project.id).toBe(id);
    expect(await count()).toBe(1);
    expect(await observer.prisma.importJob.count({ where: { organizationId: owner.org, targetProjectId: id } })).toBe(
      1,
    );
    expect(
      await observer.prisma.projectActivity.count({ where: { projectId: id, action: 'project.import_zip' } }),
    ).toBe(1);
    expect(await readFile(join(directory, id, 'notes.txt'), 'utf8')).toBe('first');

    const replica = await buildApiApp({
      store: observer,
      projectStorage: storage,
      emailProvider: { send: vi.fn() },
      loggerStream: { write: vi.fn() },
    });

    try {
      const replay = await replica.inject({
        method: 'POST',
        url: '/orgs/' + owner.org + '/projects/import/zip',
        headers: { authorization: 'Bearer ' + owner.token },
        payload: body,
      });
      expect(replay.statusCode).toBe(200);
      expect(replay.json()).toMatchObject({ project: { id }, replayed: true });
    } finally {
      await replica.close();
    }
  });

  it('leaves no receipt on manifest rollback so the same attempt can succeed', async () => {
    const { upload, owner, count } = await attemptFixture(1);
    const manifest = vi.spyOn(store, 'upsertProjectIdeState').mockRejectedValueOnce(new Error('manifest refused'));

    try {
      expect((await upload()).statusCode).toBe(500);
      expect(await count()).toBe(0);
      expect(await observer.prisma.importJob.count({ where: { organizationId: owner.org } })).toBe(0);
    } finally {
      manifest.mockRestore();
    }

    const next = await upload();
    expect(next.statusCode).toBe(201);
    expect(await count()).toBe(1);
    expect(await readFile(join(directory, next.json().project.id, 'notes.txt'), 'utf8')).toBe('first');
  });

  it('rejects changed bytes or name for a ZIP attempt but allows a fresh intentional import', async () => {
    const { upload, count } = await attemptFixture();
    const response = await upload();
    expect(response.statusCode).toBe(201);

    const changed = new JSZip();
    changed.file('notes.txt', 'second');
    expect((await upload({ zipBase64: await changed.generateAsync({ type: 'base64' }) })).statusCode).toBe(409);
    expect((await upload({ name: 'Other' })).statusCode).toBe(409);
    expect(await count()).toBe(1);
    expect(await readFile(join(directory, response.json().project.id, 'notes.txt'), 'utf8')).toBe('first');

    const next = await upload({ attemptId: randomUUID().replaceAll('-', '') });
    expect(next.statusCode).toBe(201);
    expect(next.json().project.id).not.toBe(response.json().project.id);
    expect(await count()).toBe(2);
  });

  it('scopes a ZIP attempt to both the authenticated user and the organization', async () => {
    const { upload, owner } = await attemptFixture();
    const peer = await register();
    const first = await upload();
    expect((await upload({}, peer.token)).statusCode).toBe(404);
    await store.addMember({ organizationId: owner.org, userId: peer.id, roleKey: 'editor' });

    const shared = await upload({}, peer.token);
    const personal = await upload({}, peer.token, peer.org);
    expect([first.statusCode, shared.statusCode, personal.statusCode]).toEqual([201, 201, 201]);
    expect(new Set([first, shared, personal].map((r) => r.json().project.id)).size).toBe(3);
    expect((await upload({}, peer.token)).json().project.id).toBe(shared.json().project.id);
  });

  it('recovers a durable ZIP receipt after a lost database acknowledgement without a second write', async () => {
    const { upload, count } = await attemptFixture();
    const create = store.createImportedProject.bind(store);

    const lost = vi.spyOn(store, 'createImportedProject').mockImplementationOnce(async (...args) => {
      await create(...args);
      throw new Error('lost acknowledgement');
    });

    const writes = vi.spyOn(storage, 'writeFiles');

    try {
      const initial = await upload();
      expect(initial.statusCode).toBe(201);
      expect(lost).toHaveBeenCalledTimes(1);

      const replay = await upload();
      expect(replay.statusCode).toBe(200);

      const id = initial.json().project.id;
      expect(replay.json().project.id).toBe(id);
      expect(writes).toHaveBeenCalledTimes(1);
      expect(await count()).toBe(1);
      expect(await readFile(join(directory, id, 'notes.txt'), 'utf8')).toBe('first');
    } finally {
      writes.mockRestore();
      lost.mockRestore();
    }
  });

  it('creates one complete project for two ordinary requests competing for one slot', async () => {
    const owner = await register();
    await store.createQuotaOverride({ organizationId: owner.org, key: 'projects.count', limit: 1, reason: 'fixture' });

    const responses = await Promise.all(
      ['First', 'Second'].map((name) => request('POST', '/orgs/' + owner.org + '/projects', owner.token, { name })),
    );
    expect(responses.map((r) => r.statusCode).sort()).toEqual([201, 429]);
    expect(responses.find((r) => r.statusCode === 429)?.json().code).toBe('QUOTA_EXCEEDED');

    const id = responses.find((r) => r.statusCode === 201)!.json().project.id;
    expect(
      await observer.prisma.project.findMany({ where: { organizationId: owner.org }, select: { id: true } }),
    ).toEqual([{ id }]);
    expect((await observer.getProjectIdeState(id))?.state).toMatchObject({
      files: { entries: expect.arrayContaining([expect.objectContaining({ path: 'README.md' })]) },
    });
    expect((await request('GET', '/projects/' + id, owner.token)).statusCode).toBe(200);
  });

  it('admits exactly one first manifest and preserves it under a stale concurrent save', async () => {
    const owner = await register();
    const { id: projectId } = await store.createProject({
      organizationId: owner.org,
      name: 'Manifest fixture',
      slug: randomUUID(),
    });
    const clients = [store, observer];
    expect(await Promise.all(clients.map((client) => client.getProjectIdeState(projectId)))).toEqual([
      undefined,
      undefined,
    ]);
    const states = clients.map((_, i) => ({
      files: { entries: [{ path: 'index.txt', content: String(i) }] },
      chat: { messages: [String(i)] },
    }));
    const writes = await Promise.allSettled(
      clients.map((client, i) => client.upsertProjectIdeState({ projectId, state: states[i], expectedVersion: null })),
    );
    expect(writes.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(writes.find((result) => result.status === 'rejected')).toMatchObject({
      reason: { code: 'IDE_STATE_VERSION_CONFLICT' },
    });
    const winner = writes.findIndex((result) => result.status === 'fulfilled');
    const saved = await observer.getProjectIdeState(projectId);
    expect(saved).toMatchObject({ version: 1, state: states[winner] });
    expect(writes[winner]).toMatchObject({ value: saved });
    const reopened = await request('GET', '/projects/' + projectId + '/ide-state', owner.token);
    expect(reopened.statusCode).toBe(200);
    expect(reopened.json().ideState).toMatchObject({ version: 1, state: states[winner] });
  });

  it('holds the last project slot through import manifest commit or rollback', async () => {
    for (const commit of [false, true]) {
      const owner = await register();
      await store.createQuotaOverride({
        organizationId: owner.org,
        key: 'projects.count',
        limit: 1,
        reason: 'fixture',
      });
      const id = randomUUID();
      let release!: () => void;
      let staged!: () => void;
      const gate = new Promise<void>((done) => {
        release = done;
      });
      const written = new Promise<void>((done) => {
        staged = done;
      });

      const imported = store.createImportedProject(
        { id, organizationId: owner.org, name: 'Imported', slug: 'imported' },
        async (reader) => {
          expect(await reader.countProjects(owner.org)).toBe(0);
        },
        async (writer) => {
          await writer.upsertProjectIdeState({ projectId: id, state: { fixture: 'A' } });
          staged();
          await gate;
          if (!commit) throw new Error('fixture rollback');
        },
      );
      let ordinary: Promise<Awaited<ReturnType<typeof request>>> | undefined;
      try {
        await Promise.race([
          written,
          imported.then(() => {
            throw new Error('import escaped gate');
          }),
        ]);
        expect(await observer.getProject(id)).toBeUndefined();
        expect(await observer.getProjectIdeState(id)).toBeUndefined();
        ordinary = request('POST', '/orgs/' + owner.org + '/projects', owner.token, { name: 'Ordinary' }).then(
          (r) => r,
        );
        await vi.waitFor(
          async () => {
            const [locks] = await observer.prisma.$queryRaw<Array<{ blocked: boolean }>>`
            SELECT EXISTS (
              SELECT FROM pg_locks w JOIN pg_locks h ON h.pid = ANY(pg_blocking_pids(w.pid))
              WHERE w.locktype = 'advisory' AND NOT w.granted AND h.granted
                AND h.locktype = w.locktype AND h.database = w.database
                AND h.classid = w.classid AND h.objid = w.objid AND h.objsubid = w.objsubid
                AND w.objid::bigint = (hashtext(${'projects:' + owner.org})::bit(32))::bigint
                AND w.database = (SELECT oid FROM pg_database WHERE datname = current_database())
            ) AS blocked
          `;
            expect(locks.blocked).toBe(true);
          },
          { timeout: 5000 },
        );
      } finally {
        release();
        await Promise.allSettled([imported, ordinary]);
      }

      const response = await ordinary!;
      expect(await observer.countProjects(owner.org)).toBe(1);
      if (!commit) {
        await expect(imported).rejects.toThrow('fixture rollback');
        expect(response.statusCode).toBe(201);
        expect(await observer.getProject(id)).toBeUndefined();
        expect(await observer.getProjectIdeState(id)).toBeUndefined();
        continue;
      }

      expect((await imported).id).toBe(id);
      expect(response.statusCode).toBe(429);
      expect(response.json().code).toBe('QUOTA_EXCEEDED');
      const saved = await observer.getProjectIdeState(id);
      expect(saved?.state).toEqual({ fixture: 'A' });
      const writes = await Promise.allSettled(
        [store, observer].map((client, i) =>
          client.upsertProjectIdeState({ projectId: id, expectedVersion: saved!.version, state: { fixture: i } }),
        ),
      );
      expect(writes.filter((row) => row.status === 'fulfilled')).toHaveLength(1);
      expect(writes.find((row) => row.status === 'rejected')).toMatchObject({
        reason: { code: 'IDE_STATE_VERSION_CONFLICT' },
      });
      expect(writes.find((row) => row.status === 'fulfilled')).toMatchObject({
        value: await observer.getProjectIdeState(id),
      });
    }
  }, 30000);

  it('rolls back the inserted project when the lock transaction aborts before commit', async () => {
    const owner = await register();
    const original = store.createProject.bind(store);

    let faultReached = false;

    const fault = vi.spyOn(store, 'createProject').mockImplementation(async (...args) => {
      const project = await original(...args);

      if (args[0].organizationId === owner.org) {
        faultReached = true;
        throw new Error('Synthetic abort after insert');
      }

      return project;
    });

    try {
      const response = await request('POST', '/orgs/' + owner.org + '/projects', owner.token, {
        name: 'Rollback fixture',
      });
      expect(faultReached).toBe(true);
      expect(response.statusCode).toBe(500);
      expect(await observer.prisma.project.count({ where: { organizationId: owner.org } })).toBe(0);
    } finally {
      fault.mockRestore();
    }
  });

  it('restores the same owner account and project through captured reset mail', async () => {
    const owner = await register();
    const projects = '/orgs/' + owner.org + '/projects';
    const created = await request('POST', projects, owner.token, { name: 'Account recovery fixture' });
    expect(created.statusCode).toBe(201);
    const id = created.json().project.id;
    const reset = await request('POST', '/auth/password-reset/request', undefined, { email: owner.email });
    expect(reset.json().accepted).toBe(true);
    const token = mailToken(owner.email, 'reset-password');
    const password = randomUUID() + 'Qa!';
    const confirm = () => request('POST', '/auth/password-reset/confirm', undefined, { token, password });
    expect((await confirm()).statusCode).toBe(200);
    expect((await confirm()).statusCode).toBe(400);
    expect((await request('GET', projects, owner.token)).statusCode).toBe(401);
    expect(
      (await request('POST', '/auth/login', undefined, { email: owner.email, password: owner.password })).statusCode,
    ).toBe(401);
    const login = await request('POST', '/auth/login', undefined, { email: owner.email, password });
    expect(login.statusCode).toBe(200);
    expect(login.json().user.id).toBe(owner.id);
    const reopened = await request('GET', projects, login.json().token);
    expect(reopened.json().projects.map((p: { id: string }) => p.id)).toContain(id);
    expect((await request('POST', '/auth/logout', login.json().token)).statusCode).toBe(200);
    expect((await request('GET', projects, login.json().token)).statusCode).toBe(401);
  });

  it('accepts a new editor once, enforces preview and viewer access, and rejects an expired invitation', async () => {
    const owner = await register();
    const editor = await register();
    const viewer = await register();
    const outside = await register();
    await store.createQuotaOverride({ organizationId: owner.org, key: 'team.members', limit: 6, reason: 'fixture' });

    const create = await request('POST', '/orgs/' + owner.org + '/projects', owner.token, { name: 'Private fixture' });
    expect(create.statusCode).toBe(201);

    const id = create.json().project.id;
    const project = '/projects/' + id;
    const ws = await store.createWorkspace({ projectId: id, name: 'Private fixture', runtimeMode: 'container' });
    const invitePath = '/orgs/' + owner.org + '/invitations';
    const invite = await request('POST', invitePath, owner.token, { email: editor.email, roleKey: 'editor' });
    expect(invite.statusCode).toBe(201);
    expect(await observer.getMembership(editor.id, owner.org)).toBeFalsy();

    const accept = (token: string, invitation: string) =>
      request('POST', '/invitations/accept', token, { token: invitation });
    expect((await accept(editor.token, invite.json().token)).statusCode).toBe(200);
    expect((await accept(editor.token, invite.json().token)).statusCode).toBe(400);

    const login = await request('POST', '/auth/login', undefined, { email: editor.email, password: editor.password });
    expect(login.statusCode).toBe(200);
    expect(login.json().user.id).toBe(editor.id);
    expect(
      (await request('PATCH', project + '/settings', login.json().token, { description: 'Edited' })).statusCode,
    ).toBe(200);
    expect((await observer.prisma.project.findUniqueOrThrow({ where: { id } })).description).toBe('Edited');

    await store.addMember({ organizationId: owner.org, userId: viewer.id, roleKey: 'viewer' });
    expect((await request('GET', project, viewer.token)).statusCode).toBe(200);
    expect((await request('PATCH', project + '/settings', viewer.token, { description: 'Denied' })).statusCode).toBe(
      403,
    );
    expect((await request('GET', project, outside.token)).statusCode).toBe(404);
    expect((await request('GET', '/api/runtime/workspaces/' + ws.id + '/preview/3000', outside.token)).statusCode).toBe(
      404,
    );

    const ownedFiles = await request('GET', project + '/files', owner.token);
    expect(ownedFiles.statusCode).toBe(200);
    expect(ownedFiles.body).toContain('README.md');
    const files = await request('GET', project + '/files', outside.token);
    expect(files.statusCode).toBe(404);
    expect(files.body).not.toContain('README.md');
    const outsidersProjects = await request('GET', '/orgs/' + outside.org + '/projects', outside.token);
    expect(outsidersProjects.json().projects.map((p: { id: string }) => p.id)).not.toContain(id);
    const late = await request('POST', invitePath, owner.token, { email: outside.email, roleKey: 'viewer' });
    expect(late.statusCode).toBe(201);
    await store.prisma.organizationInvite.update({
      where: { id: late.json().invitation.id },
      data: { expiresAt: new Date(0) },
    });
    expect((await accept(outside.token, late.json().token)).statusCode).toBe(400);
    expect(await observer.getMembership(outside.id, owner.org)).toBeFalsy();
  });
});
