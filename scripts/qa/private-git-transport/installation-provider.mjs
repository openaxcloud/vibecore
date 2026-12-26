// Server-only boundary; the supplied fetch, signing and connection adapters belong to the API.
export function installationProvider({ fetchApi, activeUserToken, signAppJwt, markRejectedUserToken }) {
  const base = 'https://api.github.com';
  const fail = (status) => Object.assign(new Error('GITHUB_AUTHORIZATION_FAILED'), { status });
  async function call(path, credential, method = 'GET', body) {
    if (!credential) throw fail(503);
    const response = await fetchApi(base + path, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      headers: {
        authorization: 'Bearer ' + credential,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'content-type': 'application/json',
        'user-agent': 'vibecore-git-broker',
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw fail([401, 403].includes(response.status) ? response.status : 502);
    }
    return response;
  }
  async function revoke(token) {
    await call('/installation/token', token, 'DELETE');
  }
  return {
    async userRepository(connectionId, repositoryId) {
      if (!Number.isSafeInteger(repositoryId) || repositoryId <= 0) throw fail(403);
      // Loader must check ownership, active status, and catalog on every operation.
      const credential = await activeUserToken(connectionId);
      if (!credential) throw fail(401);
      let response;
      try {
        response = await call('/repositories/' + repositoryId, credential.value);
      } catch (error) {
        // Compare the loaded generation before marking a connection in need of reconnect.
        if (error.status === 401) await markRejectedUserToken(connectionId, credential.generation);
        throw error;
      }
      const repo = await response.json();
      return {
        id: repo.id,
        fullName: repo.full_name,
        read: repo.permissions?.pull === true,
        write: repo.permissions?.push === true,
      };
    },
    async issue(installationId, scope) {
      if (
        !Number.isSafeInteger(installationId) ||
        installationId <= 0 ||
        scope.repository_ids?.length !== 1 ||
        !Number.isSafeInteger(scope.repository_ids[0]) ||
        scope.repository_ids[0] <= 0 ||
        !['read', 'write'].includes(scope.permissions?.contents)
      )
        throw fail(403);
      const response = await call(
        '/app/installations/' + installationId + '/access_tokens',
        await signAppJwt(),
        'POST',
        {
          repository_ids: [scope.repository_ids[0]],
          permissions: { contents: scope.permissions.contents },
        },
      );
      const data = await response.json();
      if (typeof data.token !== 'string' || !data.token) throw fail(502);
      if (
        !Array.isArray(data.repositories) ||
        data.repositories.length !== 1 ||
        data.repositories[0]?.id !== scope.repository_ids[0] ||
        data.permissions?.contents !== scope.permissions.contents ||
        Object.entries(data.permissions).some(([k, v]) => k !== 'contents' && !(k === 'metadata' && v === 'read')) ||
        !(Date.parse(data.expires_at) > Date.now())
      ) {
        await revoke(data.token);
        throw fail(403);
      }
      return { token: data.token, repositoryIds: [data.repositories[0].id], contents: data.permissions.contents };
    },
    async release(lease) {
      await revoke(lease.token);
    },
  };
}
