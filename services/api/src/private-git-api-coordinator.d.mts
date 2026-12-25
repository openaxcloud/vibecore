import type { DatabaseClient } from '@vibecore/database';
import type { ApiAppOptions } from './app.js';
import type { encodeFileBuffer, withProjectLock } from './project-storage.js';
import type { privateGitWireClient } from './private-git-wire-client.js';

export function apiCoordinator(
  prisma: DatabaseClient,
  wire: ReturnType<typeof privateGitWireClient>,
  storage: string | undefined,
  encode: typeof encodeFileBuffer,
  withLock: typeof withProjectLock,
): Promise<NonNullable<ApiAppOptions['privateGithub']>>;
