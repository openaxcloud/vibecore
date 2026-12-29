import { describe, expect, it, vi } from 'vitest';
import { buildApiApp } from './app.js';
import { PrismaApiStore } from './prisma-store.js';
import { TestApiStore } from './tests/test-api-store.js';

describe('project publication projection', () => {
  it('keeps attempts separate from active production on list, ID and slug reads', async () => {
    const now = new Date();
    const old = new Date(now.getTime() - 45 * 86400000);

    const row = (id: string, date?: Date, key = 'starter') => ({
      id,
      createdAt: now,
      updatedAt: now,
      _count: { deployments: 3 },
      deployments: date ? [{ createdAt: date }] : [],
      organization: { subscriptions: [{ plan: { key } }] },
    });

    const rows = [row('attempts'), row('live', now), row('expired', old), row('paid', old, 'pro')];

    const project = {
      findMany: vi.fn(async () => rows),
      findFirst: vi.fn(async () => rows[1]),
      findUnique: vi.fn(async () => rows[1]),
    };

    const store = new PrismaApiStore({ project } as unknown as ConstructorParameters<typeof PrismaApiStore>[0]);
    const list = await store.listProjects('org');
    expect(list.map((item) => item.hasPublishedDeployment)).toEqual([false, true, false, true]);
    expect(list[0].deploymentCount).toBe(3);
    expect((await store.getProject('live'))?.hasPublishedDeployment).toBe(true);
    expect(
      (await store.getProjectBySlugs({ organizationSlug: 'org', projectSlug: 'live' }))?.hasPublishedDeployment,
    ).toBe(true);

    for (const read of Object.values(project)) {
      expect(read).toHaveBeenCalledWith(
        expect.objectContaining({
          include: expect.objectContaining({
            deployments: {
              where: { environmentName: 'production', status: 'READY' },
              orderBy: { createdAt: 'desc' },
              take: 1,
              select: { createdAt: true },
            },
          }),
        }),
      );
    }
  });

  it('returns the publication marker through the authenticated local list and detail routes', async () => {
    const store = new TestApiStore();

    const app = await buildApiApp({
      store,
      emailProvider: {
        async send() {
          return undefined;
        },
      },
    });

    try {
      const registration = await app.inject({
        method: 'POST',
        url: '/auth/register',
        payload: {
          email: 'cards@example.com',
          password: 'password123',
          name: 'Test Cards',
          organizationName: 'Test Cards',
        },
      });
      expect(registration.statusCode).toBe(201);

      const { token, organization } = registration.json();
      const headers = { authorization: `Bearer ${token}` };
      const url = `/orgs/${organization.id}/projects`;
      const created = await app.inject({ method: 'POST', url, headers, payload: { name: 'Example' } });
      expect(created.statusCode).toBe(201);

      const id = created.json().project.id;
      const project = await store.getProject(id);

      for (const hasPublishedDeployment of [false, true]) {
        const state = { deploymentCount: 2, hasPublishedDeployment };
        Object.assign(project!, state);

        const listing = await app.inject({ method: 'GET', url, headers });
        expect(listing.json().projects[0]).toMatchObject(state);

        const detail = await app.inject({ method: 'GET', url: `/projects/${id}`, headers });
        expect(detail.json().project).toMatchObject(state);
      }
    } finally {
      await app.close();
    }
  });
});
