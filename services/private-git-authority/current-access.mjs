/*
 * Run in the trusted authority. loadConnection resolves exactly this actor's
 * active connection after catalog and tenant checks. Never pass its credential
 * through the authority HTTP response or to the transport.
 */
export function repositoryAccess({ admission, loadConnection, request = fetch }) {
  return async (binding, operation) => {
    const fail = (status) => Object.assign(new Error('PRIVATE_GIT_ACCESS'), { status });

    if (
      !['clone', 'push'].includes(operation) ||
      !Number.isSafeInteger(binding.repositoryId) ||
      binding.repositoryId < 1 ||
      !(await admission(binding, operation))
    ) {
      throw fail(403);
    }

    const connection = await loadConnection(binding.connectionId, binding.actorId);

    if (
      !connection ||
      connection.id !== binding.connectionId ||
      connection.userId !== binding.actorId ||
      connection.provider !== 'github' ||
      connection.status !== 'active' ||
      connection.revokedAt ||
      typeof connection.token !== 'string' ||
      !connection.token ||
      !/^[1-9][0-9]*$/.test(connection.externalAccountId)
    ) {
      throw fail(401);
    }

    async function read(path) {
      try {
        const r = await request('https://api.github.com' + path, {
          headers: {
            authorization: 'Bearer ' + connection.token,
            accept: 'application/vnd.github+json',
            'user-agent': 'vibecore-private-git',
          },
          redirect: 'error',
          signal: AbortSignal.timeout(15000),
        });

        if (!r.ok) {
          await r.body?.cancel();
          throw fail(r.status === 401 ? 401 : [403, 404].includes(r.status) ? 403 : 503);
        }

        return await r.json();
      } catch (e) {
        throw fail([401, 403].includes(e?.status) ? e.status : 503);
      }
    }

    const identity = await read('/user');

    if (!Number.isSafeInteger(identity?.id) || String(identity.id) !== connection.externalAccountId) {
      throw fail(403);
    }

    const repo = await read('/repositories/' + binding.repositoryId);

    if (
      repo?.id !== binding.repositoryId ||
      repo.full_name !== binding.fullName ||
      repo.permissions?.pull !== true ||
      (operation === 'push' && repo.permissions.push !== true)
    ) {
      throw fail(403);
    }

    return {
      projectWrite: true,
      id: repo.id,
      fullName: repo.full_name,
      read: true,
      write: repo.permissions.push === true,
    };
  };
}
