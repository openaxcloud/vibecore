import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';

// Run only against a fresh local PGlite fixture with the project migrations.
it.skipIf(process.env.NOTIFICATIONS_DATABASE_PROOF !== '1')(
  'retains read state and ordinary notification preferences across API and Prisma reopen',
  async () => {
    expect(process.env.NODE_ENV).toBe('test');
    expect(process.env.DATABASE_URL).toBe('postgresql://postgres@127.0.0.1:55467/notifications_proof');

    const { buildApiApp } = await import('../app.js');
    const persistence = await import('../prisma-store.js');
    const token = randomUUID();
    const headers = { authorization: `Bearer ${token}` };

    const open = async () => {
      const store = new persistence.PrismaApiStore();

      const app = await buildApiApp({
        store,
        loggerStream: { write: () => undefined },
        emailProvider: {
          async send() {
            throw new Error('Unexpected email');
          },
        },
      });

      return {
        app,
        store,
        async close() {
          await app.close();
          await store.prisma.$disconnect();
        },
      };
    };
    const matrix = {
      security: { email: true, inApp: true },
      billing: { email: true, inApp: false },
      deployments: { email: true, inApp: true },
      team: { email: true, inApp: true },
      system: { email: true, inApp: true },
    };

    const first = await open();

    try {
      const { app, store } = first;

      const user = await store.createUser({
        email: `${randomUUID()}@example.test`,
        name: 'Inbox QA',
        passwordHash: 'no-login',
      });
      await store.createSession({ userId: user.id, token, expiresAt: new Date(Date.now() + 3600000) });

      const empty = await app.inject({ method: 'GET', url: '/user/notifications', headers });
      expect(empty.json()).toEqual({ unreadCount: 0, notifications: [] });

      const row = await store.createNotification({ userId: user.id, category: 'system', title: 'Welcome' });
      await store.createNotification({ userId: user.id, category: 'team', title: 'Project update' });

      const marked = await app.inject({ method: 'POST', url: `/user/notifications/${row.id}/read`, headers });
      expect(marked.statusCode).toBe(200);
      expect(marked.json()).toMatchObject({ unreadCount: 1, notification: { id: row.id, read: true } });

      for (const preferences of [{ theme: 'dark' }, { notifications: { matrix } }]) {
        const saved = await app.inject({
          method: 'PATCH',
          url: '/user/preferences',
          headers,
          payload: { preferences },
        });
        expect(saved.statusCode).toBe(200);
      }
    } finally {
      await first.close();
    }

    // PGlite releases its single socket asynchronously after disconnect.
    await new Promise((resolve) => setTimeout(resolve, 200));

    const second = await open();

    try {
      const feed = await second.app.inject({ method: 'GET', url: '/user/notifications', headers });
      expect(feed.statusCode).toBe(200);
      expect(feed.json()).toMatchObject({
        unreadCount: 1,
        notifications: [
          { title: 'Project update', read: false, readAt: null },
          { title: 'Welcome', read: true, readAt: expect.any(String) },
        ],
      });

      const restored = await second.app.inject({ method: 'GET', url: '/user/preferences', headers });
      expect(restored.statusCode).toBe(200);
      expect(restored.json().preferences).toEqual({ theme: 'dark', notifications: { matrix } });
    } finally {
      await second.close();
    }
  },
);
