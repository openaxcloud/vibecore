import git from 'isomorphic-git';
import { appPublicEnglish, type AppPublicCopyKey } from './app-public-copy.js';
import type { ApiAppOptions } from './app.js';

type Broker = NonNullable<ApiAppOptions['privateGithub']>;

async function run<T>(operation: () => Promise<T>, isPush = false): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    const status = error && typeof error === 'object' && 'status' in error ? error.status : undefined;

    let code: AppPublicCopyKey = 'PRIVATE_GIT_UNAVAILABLE';
    let statusCode = 500;

    if (isPush && error instanceof git.Errors.PushRejectedError && error.data.reason === 'not-fast-forward') {
      code = 'GIT_PUSH_NON_FAST_FORWARD';
      statusCode = 409;
    } else if (status === 401) {
      statusCode = status;
      code = 'GITHUB_TOKEN_REJECTED';
    } else if (status === 403) {
      statusCode = status;
      code = 'GITHUB_REQUEST_FORBIDDEN';
    } else if (status === 413 || status === 502 || status === 503) {
      statusCode = status;
    }

    // The global handler logs server errors. Drop the upstream stack, cause and message.
    throw Object.assign(new Error(appPublicEnglish(code)), { code, statusCode });
  }
}

export function privateGitBoundary(broker: Broker | undefined): Broker | undefined {
  if (!broker) {
    return undefined;
  }

  return {
    ...(broker.authorizeRecovery
      ? {
          authorizeRecovery: (binding: Parameters<NonNullable<Broker['authorizeRecovery']>>[0]) =>
            run(() => broker.authorizeRecovery!(binding)),
        }
      : {}),
    ...(broker.resolveRepositoryId
      ? {
          resolveRepositoryId: (input: Parameters<NonNullable<Broker['resolveRepositoryId']>>[0]) =>
            run(() => broker.resolveRepositoryId!(input)),
        }
      : {}),
    reserve: (input) => run(() => broker.reserve(input)),
    importReserved: (input) => run(() => broker.importReserved(input)),
    activate: (input) => run(() => broker.activate(input)),
    push: (input) => run(() => broker.push(input), true),
  };
}
