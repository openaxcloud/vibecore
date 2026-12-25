// Only imported by the synthetic multiprocess rehearsal. No external fetch.
import pg from 'pg';
import { appendFile } from 'node:fs/promises';
import { once } from 'node:events';
let seq = 0;
const waiting = new Map();
process.on('message', (msg) => {
  const done = waiting.get(msg.seq);
  if (!done) return;
  waiting.delete(msg.seq);
  msg.error ? done.reject(Error('Fixture registry refused')) : done.resolve({ rows: msg.rows });
});
pg.Pool = class {
  on() {}
  async end() {}
  query(sql, args) {
    const id = ++seq;
    return new Promise((resolve, reject) => {
      waiting.set(id, { resolve, reject });
      process.send({ seq: id, sql, args });
    });
  }
};
const local = fetch;
globalThis.fetch = async (url, init) => {
  if (
    String(url) === 'https://fixture.svc.cluster.local/internal/qualification/messages' &&
    process.env.VIBECORE_WEB_ROLE
  )
    return local('http://127.0.0.1:3190/internal/qualification/messages', init);
  if (
    String(url) === 'https://api.anthropic.com/v1/messages' &&
    process.env.VIBECORE_QUALIFICATION_ROLE === 'gateway'
  ) {
    if (init.headers['x-api-key'] !== 'captive-fixture' || init.redirect !== 'error')
      throw Error('Fixture credential mismatch');
    await appendFile(process.env.QUALIFICATION_MOUNT + '/sends', '1\n');
    throw Error('Synthetic lost response');
  }
  throw Error('External network disabled');
};
if (process.env.FIXTURE_STORE === '1' || process.env.VIBECORE_QUALIFICATION_ROLE === 'issuer') {
  const { buildApiApp } = await import('../../../services/api/src/app.ts');
  const { TestApiStore } = await import('../../../services/api/src/tests/test-api-store.ts');
  const { PrismaApiStore } = await import('../../../services/api/src/prisma-store.ts');
  const store = new TestApiStore();
  const seed = await buildApiApp({ store, emailProvider: { send: async () => {} } });
  try {
    const reg = await seed.inject({
      method: 'POST',
      url: '/auth/register',
      payload: {
        email: 'fixture@qualification.invalid',
        password: 'synthetic-password',
        name: 'Fixture',
        organizationName: 'Fixture',
      },
    });
    if (reg.statusCode !== 201) throw Error('Fixture signup failed');
    const { token, organization } = reg.json();
    const headers = { authorization: 'Bearer ' + token };
    const account = (await seed.inject({ method: 'GET', url: '/auth/me', headers })).json().user.id;
    const project = (
      await seed.inject({
        method: 'POST',
        url: '/orgs/' + organization.id + '/projects',
        headers,
        payload: { name: 'fixture' },
      })
    ).json().project.id;
    for (const method of Object.getOwnPropertyNames(TestApiStore.prototype)) {
      if (method !== 'constructor' && typeof store[method] === 'function')
        PrismaApiStore.prototype[method] = store[method].bind(store);
    }
    const ack = once(process, 'message');
    process.send({ fixture: { token, account, organization: organization.id, project } });
    await ack;
  } finally {
    await seed.close();
  }
}
