import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { buildApiApp } from './app.js';
import { LocalProjectStorage } from './project-storage.js';
import { TestApiStore } from './tests/test-api-store.js';

it('lists one blank project and reopens the same identity before and after a display name change', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dashboard-project-'));
  vi.stubEnv('PROJECT_STORAGE_DIR', root);
  vi.stubEnv('OAUTH_STATE_SECRET', 'dashboard-local-test-only-state-secret');
  vi.stubEnv('ENCRYPTION_SECRET', 'dashboard-local-test-only-encryption-secret');

  const store = new TestApiStore();

  try {
    const app = await buildApiApp({
      store,
      projectStorage: new LocalProjectStorage(),
      emailProvider: { send: vi.fn(async () => undefined) },
    });

    try {
      const registration = await app.inject({
        method: 'POST',
        url: '/auth/register',
        payload: {
          email: 'dashboard@local.test',
          password: 'Password123!',
          name: 'Dashboard Tester',
          organizationName: 'Dashboard Sandbox',
        },
      });
      expect(registration.statusCode).toBe(201);

      const { token, organization } = registration.json<{ token: string; organization: { id: string } }>();
      const headers = { authorization: `Bearer ${token}` };
      const url = `/orgs/${organization.id}/projects`;
      const initial = 'Atlas Local';
      const renamed = 'Atlas Revised';
      const creation = await app.inject({ method: 'POST', url, headers, payload: { name: initial } });
      expect(creation.statusCode).toBe(201);

      const { id } = creation.json<{ project: { id: string } }>().project;
      expect(id).toBeTruthy();

      const org = await store.getOrganization(organization.id);

      async function check(name: string) {
        const list = await app.inject({ method: 'GET', url, headers });
        expect(list.statusCode).toBe(200);

        const { projects } = list.json<{ projects: { id: string; name: string; slug: string }[] }>();
        expect(projects).toMatchObject([{ id, name }]);

        const query = new URLSearchParams({ accountSlug: org!.slug, projectSlug: projects[0].slug });
        const resolved = await app.inject({ method: 'GET', url: `/projects/resolve?${query}`, headers });
        expect(resolved.statusCode).toBe(200);
        expect(resolved.json()).toMatchObject({ project: { id, name } });

        const detail = await app.inject({ method: 'GET', url: `/projects/${projects[0].id}`, headers });
        expect(detail.statusCode).toBe(200);
        expect(detail.json()).toMatchObject({ project: { id, name } });
        expect(await store.listProjects(organization.id)).toMatchObject([{ id, name }]);
      }

      await check(initial);

      const files = await new LocalProjectStorage().listFiles(id);
      expect(files.length).toBeGreaterThan(0);

      const patch = await app.inject({
        method: 'PATCH',
        url: `/projects/${id}/settings`,
        headers,
        payload: { name: renamed },
      });
      expect(patch.statusCode).toBe(200);
      await check(renamed);
      expect(await new LocalProjectStorage().listFiles(id)).toEqual(files);
    } finally {
      await app.close();
    }
  } finally {
    vi.unstubAllEnvs();
  }
});
