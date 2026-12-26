import assert from 'node:assert/strict';
import test from 'node:test';
import { repositoryAccess } from './current-access.mjs';

test('current provider identity and stable repository are checked again for each operation', async () => {
  const binding = { repositoryId: 31, fullName: 'fixture/demo', connectionId: 'link', actorId: 'actor' };

  const connection = {
    id: 'link',
    userId: 'actor',
    provider: 'github',
    status: 'active',
    externalAccountId: '27',
    token: 'fixture',
  };

  let account = 27,
    status = 200,
    allowed = true,
    write = true;

  const urls = [];

  const current = repositoryAccess({
    admission: async () => allowed,
    loadConnection: async () => connection,
    request: async (url, opts) => {
      urls.push(url);
      assert.equal(opts.redirect, 'error');
      assert.equal(opts.headers.authorization, 'Bearer fixture');

      return Response.json(
        url.endsWith('/user')
          ? { id: account }
          : { id: 31, full_name: 'fixture/demo', permissions: { pull: true, push: write } },
        { status },
      );
    },
  });
  assert.equal((await current(binding, 'push')).write, true);
  write = false;
  await assert.rejects(current(binding, 'push'), { status: 403 });
  assert.equal((await current(binding, 'clone')).write, false);
  account = 28;
  await assert.rejects(current(binding, 'clone'), { status: 403 });
  assert.equal(urls.at(-1), 'https://api.github.com/user');
  status = 401;
  await assert.rejects(current(binding, 'clone'), { status: 401 });
  allowed = false;

  const calls = urls.length;
  await assert.rejects(current(binding, 'clone'), { status: 403 });
  assert.equal(urls.length, calls);
});
