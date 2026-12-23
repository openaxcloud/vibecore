import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { expect, it, vi } from 'vitest';
import { buildApiApp } from '../app.js';
import { PrismaApiStore } from '../prisma-store.js';

const ciDatabase = 'postgresql://vibecore:vibecore@127.0.0.1:55432/vibecore';

function decision(workflow?: string, runner?: string, database?: string) {
  if (workflow !== 'Production CI') return 'skip';
  if (runner !== 'github-hosted' || database !== ciDatabase) return 'deny';
  return 'run';
}

it('requires the disposable hosted database in Production CI only', () => {
  expect(decision(undefined)).toBe('skip');
  expect(decision('Other', 'github-hosted', ciDatabase)).toBe('skip');
  expect(decision('Production CI', 'github-hosted', ciDatabase)).toBe('run');
  expect(decision('Production CI', 'self-hosted', ciDatabase)).toBe('deny');
  expect(decision('Production CI', undefined, ciDatabase)).toBe('deny');
  expect(decision('Production CI', 'github-hosted')).toBe('deny');
  expect(decision('Production CI', 'github-hosted', ciDatabase + '_other')).toBe('deny');
});

const admission = decision(process.env.GITHUB_WORKFLOW, process.env.RUNNER_ENVIRONMENT, process.env.DATABASE_URL);
it.skipIf(admission === 'skip')(
  'reopens the verified owner project in a new password session',
  async () => {
    expect(admission, 'Production CI requires its disposable database and hosted runner').toBe('run');
    const schema = 'account_' + randomUUID().replaceAll('-', '');
    const email = schema + '@example.test';
    const password = randomUUID() + 'Qa!';
    let link: URL | undefined;
    const capture = createServer(async (req, res) => {
      if (req.method !== 'POST' || req.url !== '/emails') return void res.writeHead(404).end();
      let body = '';
      for await (const chunk of req) body += chunk;
      const message = JSON.parse(body);
      if (![email, 'other-' + email].includes(message.to)) return void res.writeHead(400).end();
      if (message.to === email && !link) {
        const line = message.text
          .split(/\s+/)
          .find((word: string) => word.startsWith('http://127.0.0.1:5173/verify-email?'));
        if (line) link = new URL(line);
      }
      res.writeHead(200).end('{}');
    });
    await new Promise<void>((ok, fail) => capture.once('error', fail).listen(0, '127.0.0.1', ok));
    const admin = new PrismaApiStore();
    let created = false;
    const apps: Awaited<ReturnType<typeof buildApiApp>>[] = [];
    const stores: PrismaApiStore[] = [];
    const errors: unknown[] = [];
    try {
      await admin.prisma.$executeRawUnsafe('CREATE DATABASE "' + schema + '"');
      created = true;
      vi.stubEnv('DATABASE_URL', new URL(schema, ciDatabase).href);
      vi.stubEnv('APP_PUBLIC_URL', 'http://127.0.0.1:5173');
      vi.stubEnv('EMAIL_HTTP_ENDPOINT', 'http://127.0.0.1:' + (capture.address() as AddressInfo).port + '/emails');
      vi.stubEnv('EMAIL_HTTP_TOKEN', '');
      execFileSync('pnpm', ['--filter', '@vibecore/database', 'db:deploy'], {
        cwd: resolve(__dirname, '../../../..'),
        stdio: 'pipe',
      });
      async function start() {
        const store = new PrismaApiStore();
        stores.push(store);
        const app = await buildApiApp({ store });
        apps.push(app);
        return app;
      }
      const first = await start();
      const register = async (app: typeof first, address: string) => {
        const response = await app.inject({
          method: 'POST',
          url: '/auth/register',
          payload: { name: 'Local QA', email: address, password },
        });
        expect(response.statusCode).toBe(201);
        return response.json();
      };
      const owner = await register(first, email);
      expect(Boolean(link?.searchParams.get('token'))).toBe(true);
      const verified = await first.inject({
        method: 'POST',
        url: '/auth/verify-email',
        payload: { token: link!.searchParams.get('token') },
      });
      expect(verified.statusCode).toBe(200);
      const projects = '/orgs/' + owner.organization.id + '/projects';
      const headers = { authorization: 'Bearer ' + owner.token };
      const project = await first.inject({
        method: 'POST',
        url: projects,
        headers,
        payload: { name: 'Local private project' },
      });
      expect(project.statusCode).toBe(201);
      const id = project.json().project.id;
      expect((await first.inject({ method: 'POST', url: '/auth/logout', headers })).statusCode).toBe(200);
      const second = await start();
      const login = await second.inject({ method: 'POST', url: '/auth/login', payload: { email, password } });
      expect(login.statusCode).toBe(200);
      expect(login.json().user.id).toBe(owner.user.id);
      expect(Boolean(login.json().token && login.json().token !== owner.token)).toBe(true);
      const list = async (org: string, token: string) => {
        const response = await second.inject({
          url: '/orgs/' + org + '/projects',
          headers: { authorization: 'Bearer ' + token },
        });
        expect(response.statusCode).toBe(200);
        return response.json().projects.map((p: { id: string }) => p.id);
      };
      expect(await list(owner.organization.id, login.json().token)).toContain(id);
      expect(
        (
          await second.inject({
            url: '/projects/' + id + '/dashboard',
            headers: { authorization: 'Bearer ' + login.json().token },
          })
        ).statusCode,
      ).toBe(200);
      const other = await register(second, 'other-' + email);
      expect(await list(other.organization.id, other.token)).not.toContain(id);
    } catch (error) {
      errors.push(error);
    } finally {
      async function attempt(operation: () => unknown) {
        try {
          await operation();
        } catch (error) {
          errors.push(error);
        }
      }
      for (const app of apps) await attempt(() => app.close());
      for (const store of stores) await attempt(() => store.prisma.$disconnect());
      if (created) {
        await attempt(() => admin.prisma.$executeRawUnsafe('DROP DATABASE "' + schema + '" WITH (FORCE)'));
      }
      await attempt(() => admin.prisma.$disconnect());
      await attempt(() => vi.unstubAllEnvs());
      await attempt(() => new Promise<void>((ok, fail) => capture.close((error) => (error ? fail(error) : ok()))));
    }
    if (errors.length) throw new AggregateError(errors, 'Account contract or cleanup failed');
  },
);
