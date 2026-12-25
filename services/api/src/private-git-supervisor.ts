import { closeSync, fstatSync } from 'node:fs';
import { Socket } from 'node:net';
import type { DatabaseClient } from '@vibecore/database';
import type { ApiAppOptions } from './app.js';
import { apiCoordinator } from './private-git-api-coordinator.mjs';
import { privateGitWireClient } from './private-git-wire-client.js';
import { encodeFileBuffer, withProjectLock } from './project-storage.js';

/*
 * A single-use inherited pipe carries the API client identity at launch.
 * Consume and close it before starting the HTTP listener or any Git subprocess.
 */
export async function privateGitSupervisor(prisma: DatabaseClient): Promise<ApiAppOptions['privateGithub']> {
  if (process.env.PRIVATE_GIT_SUPERVISOR_ENABLED !== '1' || process.env.PRIVATE_GIT_IDENTITY_FD !== '3') {
    return undefined;
  }

  let bytes: Buffer | undefined;

  try {
    const stat = fstatSync(3);

    if (!stat.isFIFO() && !stat.isSocket()) {
      closeSync(3);
      return undefined;
    }

    bytes = Buffer.alloc(32769);

    let size = 0;

    const pipe = new Socket({ fd: 3, readable: true, writable: false });
    const timer = setTimeout(() => pipe.destroy(new Error()), 3000);

    try {
      for await (const chunk of pipe) {
        if (size + chunk.length >= bytes.length) {
          return undefined;
        }

        chunk.copy(bytes, size);
        size += chunk.length;
        chunk.fill(0);
      }
    } finally {
      clearTimeout(timer);
      pipe.destroy();
    }

    if (!size || size === bytes.length || !process.env.PRIVATE_GIT_WIRE_ORIGIN || !process.env.PRIVATE_GIT_WIRE_PIN) {
      return undefined;
    }

    const identity: unknown = JSON.parse(bytes.subarray(0, size).toString());

    if (
      !identity ||
      typeof identity !== 'object' ||
      !('cert' in identity) ||
      typeof identity.cert !== 'string' ||
      !('key' in identity) ||
      typeof identity.key !== 'string' ||
      !('ca' in identity) ||
      typeof identity.ca !== 'string' ||
      Object.keys(identity).length !== 3
    ) {
      return undefined;
    }

    const wire = privateGitWireClient({
      origin: process.env.PRIVATE_GIT_WIRE_ORIGIN,
      fingerprint: process.env.PRIVATE_GIT_WIRE_PIN,
      key: Buffer.from(identity.key),
      cert: Buffer.from(identity.cert),
      ca: Buffer.from(identity.ca),
    });

    return await apiCoordinator(prisma, wire, process.env.PROJECT_STORAGE_DIR, encodeFileBuffer, withProjectLock);
  } catch {
    return undefined;
  } finally {
    bytes?.fill(0);
  }
}
