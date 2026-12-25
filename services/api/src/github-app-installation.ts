import { createPrivateKey, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { appPublicEnglish } from './app-public-copy.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const base = 'https://api.github.com';
const directory = '/var/run/vibecore-private-git';
const fail = (status: number) => Object.assign(new Error(appPublicEnglish('PRIVATE_GIT_UNAVAILABLE')), { status });

/** Loads only the API's projected Secret, never login or connector OAuth credentials. */
export function loadGithubAppInstallation(
  enabled: string | undefined,
  read = (name: string) => readFileSync(directory + '/' + name, 'utf8'),
  request: typeof fetch = fetch,
) {
  if (enabled !== '1') {
    return undefined;
  }

  try {
    const id = read('app-id').trim();
    const key = createPrivateKey(read('private-key'));

    if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id)) || key.asymmetricKeyType !== 'rsa') {
      return undefined;
    }

    if ((key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) {
      return undefined;
    }

    async function call(path: string, bearer: string, method = 'GET', body?: object) {
      const response = await request(base + path, {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
        headers: {
          authorization: 'Bearer ' + bearer,
          accept: 'application/vnd.github+json',
          'content-type': 'application/json',
          'user-agent': 'vibecore-private-git',
        },
        body: body && JSON.stringify(body),
      });

      if (!response.ok) {
        await response.body?.cancel();
        throw fail(response.status === 403 ? 403 : response.status === 404 ? 403 : 503);
      }

      return response;
    }

    function jwt() {
      const now = Math.floor(Date.now() / 1000);
      const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
      const data = encode({ alg: 'RS256', typ: 'JWT' }) + '.' + encode({ iss: id, iat: now - 30, exp: now + 240 });

      return data + '.' + sign('RSA-SHA256', Buffer.from(data), key).toString('base64url');
    }

    async function installationFor(fullName: string) {
      if (!/^[a-z\d-]+\/[a-z\d_.-]+$/i.test(fullName) || ['.', '..'].includes(fullName.split('/')[1])) {
        throw fail(403);
      }

      const installation = await (await call('/repos/' + fullName + '/installation', jwt())).json();

      if (
        !isRecord(installation) ||
        typeof installation.id !== 'number' ||
        installation.app_id !== Number(id) ||
        !Number.isSafeInteger(installation.id) ||
        installation.id <= 0 ||
        installation.suspended_at !== null
      ) {
        throw fail(403);
      }

      return installation.id;
    }

    return {
      installationFor,
      async withRepositoryToken<T>(
        installationId: number,
        repositoryId: number,
        permission: 'read' | 'write',
        fullName: string,
        currentRepository: () => Promise<{ id: number; fullName: string; read: boolean; write: boolean }>,
        operation: (token: string, signal: AbortSignal) => Promise<T>,
      ) {
        if (
          ![installationId, repositoryId].every((n) => Number.isSafeInteger(n) && n > 0) ||
          !['read', 'write'].includes(permission)
        ) {
          throw fail(403);
        }

        const current = await currentRepository();

        if (
          current.id !== repositoryId ||
          current.fullName !== fullName ||
          !current.read ||
          (permission === 'write' && !current.write)
        ) {
          throw fail(403);
        }

        if ((await installationFor(fullName)) !== installationId) {
          throw fail(403);
        }

        const response = await call('/app/installations/' + installationId + '/access_tokens', jwt(), 'POST', {
          repository_ids: [repositoryId],
          permissions: { contents: permission },
        });

        const lease = await response.json();

        if (!isRecord(lease) || typeof lease.token !== 'string' || !lease.token) {
          throw fail(503);
        }

        try {
          const remaining = Date.parse(typeof lease.expires_at === 'string' ? lease.expires_at : '') - Date.now();

          if (
            !Number.isFinite(remaining) ||
            remaining <= 0 ||
            !Array.isArray(lease.repositories) ||
            lease.repositories.length !== 1 ||
            !isRecord(lease.repositories[0]) ||
            lease.repositories[0].id !== repositoryId ||
            !isRecord(lease.permissions) ||
            lease.permissions.contents !== permission ||
            Object.entries(lease.permissions).some(
              ([key, value]) => key !== 'contents' && !(key === 'metadata' && value === 'read'),
            )
          ) {
            throw fail(403);
          }

          return await operation(lease.token, AbortSignal.timeout(Math.min(remaining, 60000)));
        } finally {
          await call('/installation/token', lease.token, 'DELETE');
        }
      },
    };
  } catch {
    return undefined;
  }
}
