import test from 'node:test';
import assert from 'node:assert/strict';
import { installationProvider } from './installation-provider.mjs';

test('installation lease is narrowed by stable ID and released; only user 401 requests reconnect', async () => {
  const calls = [],
    reconnect = [];
  let userStatus = 200,
    issuedId = 42;
  const provider = installationProvider({
    activeUserToken: async () => ({ value: 'synthetic-user', generation: 'old' }),
    markRejectedUserToken: async (...args) => reconnect.push(args),
    signAppJwt: async () => 'synthetic-app',
    async fetchApi(url, init) {
      assert.equal(init.redirect, 'error');
      const path = new URL(url).pathname;
      calls.push(path);
      if (path === '/repositories/42') {
        assert.equal(init.headers.authorization, 'Bearer synthetic-user');
        return Response.json(
          { id: 42, full_name: 'Fixture/Repo', permissions: { pull: true, push: true } },
          { status: userStatus },
        );
      }
      if (path === '/app/installations/8/access_tokens') {
        assert.equal(init.headers.authorization, 'Bearer synthetic-app');
        assert.deepEqual(JSON.parse(init.body), { repository_ids: [42], permissions: { contents: 'read' } });
        return Response.json(
          {
            repositories: [{ id: issuedId }],
            permissions: { contents: 'read', metadata: 'read' },
            expires_at: new Date(Date.now() + 60000).toISOString(),
            token: 'synthetic-installation',
          },
          { status: 201 },
        );
      }
      assert.equal(path, '/installation/token');
      assert.equal(init.method, 'DELETE');
      assert.equal(init.headers.authorization, 'Bearer synthetic-installation');
      return new Response(null, { status: 204 });
    },
  });
  assert.equal((await provider.userRepository('connection', 42)).id, 42);
  const params = { repository_ids: [42], permissions: { contents: 'read' } };
  await provider.release(await provider.issue(8, params));
  issuedId = 87;
  await assert.rejects(provider.issue(8, params), { status: 403 });
  assert.equal(calls.filter((p) => p === '/installation/token').length, 2);
  for (const status of [403, 401]) {
    userStatus = status;
    await assert.rejects(provider.userRepository('connection', 42), { status });
  }
  assert.deepEqual(reconnect, [['connection', 'old']]);
});
