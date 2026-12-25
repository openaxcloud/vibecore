import { createPublicKey, randomUUID, verify } from 'node:crypto';
import type { DatabaseClient } from '@vibecore/database';
import { z } from 'zod';
import type { ApiAppOptions } from './app.js';

const protocol = 'vibecore-private-git/1';
const operations = ['resolveRepositoryId', 'reserve', 'importReserved', 'authorizeRecovery', 'push'] as const;
const unavailable = () => Object.assign(new Error(), { status: 503 });

function checked<S extends z.ZodTypeAny>(schema: S, value: unknown): z.infer<S> {
  const parsed = schema.safeParse(value);

  if (!parsed.success) {
    throw unavailable();
  }

  return parsed.data;
}

const canonicalRepo = /^https:\/\/github\.com\/[A-Za-z0-9-]+\/[A-Za-z0-9_][A-Za-z0-9_.-]*$/;
const id = z.string().uuid();
const repoId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);

const files = z.array(
  z
    .object({
      path: z.string(),
      content: z.string(),
      updatedAt: z.string(),
      encoding: z.enum(['utf8', 'base64']).optional(),
    })
    .strict(),
);
const envelope = z
  .object({ protocol: z.literal(protocol), id, status: z.number().int(), value: z.unknown().optional() })
  .strict();

/*
 * Only the supervisor which launched this API process owns the other end of
 * Node's inherited IPC channel. No socket listener, key or token is exposed
 * to Git subprocesses. Pin the supervisor's public identity at startup.
 */
export async function privateGitSupervisor(prisma: DatabaseClient): Promise<ApiAppOptions['privateGithub']> {
  if (
    process.env.PRIVATE_GIT_SUPERVISOR_ENABLED !== '1' ||
    !process.send ||
    !process.connected ||
    !process.env.PRIVATE_GIT_SUPERVISOR_PUBLIC_KEY
  ) {
    return undefined;
  }

  let key;

  try {
    key = createPublicKey({
      key: Buffer.from(process.env.PRIVATE_GIT_SUPERVISOR_PUBLIC_KEY, 'base64'),
      format: 'der',
      type: 'spki',
    });

    if (key.asymmetricKeyType !== 'ed25519') {
      return undefined;
    }

    /*
     * Readiness is read-only. A configured peer without the additive migration
     * must not expose connections or accept a reservation.
     */
    await prisma.$queryRaw`SELECT g."expectedEntriesHash",e.permission,c.scope,n.fingerprint
      FROM "GitHubPrivateImport" g,"GitHubGitEnrollment" e,"GitHubGitCommand" c,"GitHubGitGrant" n LIMIT 0`;
  } catch {
    return undefined;
  }

  const pending = new Map<string, (status: number, value: unknown) => void>();

  const onMessage = (message: unknown) => {
    const parsed = envelope.safeParse(message);

    if (parsed.success) {
      pending.get(parsed.data.id)?.(parsed.data.status, parsed.data.value);
    }
  };
  process.on('message', onMessage);

  const close = () => {
    process.off('message', onMessage);
    process.off('disconnect', close);

    for (const done of pending.values()) {
      done(503, undefined);
    }
  };
  process.once('disconnect', close);

  function call(op: string, input: unknown, timeout = 120_000): Promise<unknown> {
    if (!process.connected || !process.send || pending.size >= 64) {
      return Promise.reject(unavailable());
    }

    const send = process.send.bind(process);
    const requestId = randomUUID();

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => done(503, undefined), timeout);

      const done = (status: number, value: unknown) => {
        clearTimeout(timer);

        if (!pending.delete(requestId)) {
          return;
        }

        if (status === 200) {
          resolve(value);
        } else {
          reject(Object.assign(new Error(), { status: [401, 403, 413, 502].includes(status) ? status : 503 }));
        }
      };
      pending.set(requestId, done);

      try {
        send({ protocol, id: requestId, op, input }, (err) => {
          if (err) {
            done(503, undefined);
          }
        });
      } catch {
        done(503, undefined);
      }
    });
  }

  const nonce = randomUUID();

  try {
    const proof = z
      .object({ signature: z.string().max(128) })
      .strict()
      .parse(await call('hello', { nonce, operations }, 3000));

    if (
      !verify(
        null,
        Buffer.from(JSON.stringify([protocol, nonce, ...operations])),
        key,
        Buffer.from(proof.signature, 'base64url'),
      )
    ) {
      throw unavailable();
    }
  } catch {
    close();
    return undefined;
  }

  return {
    async resolveRepositoryId(input) {
      return checked(repoId, await call('resolveRepositoryId', input));
    },
    async reserve(input) {
      return checked(z.object({ reservationId: id }).strict(), await call('reserve', input));
    },
    async importReserved(input) {
      if (!canonicalRepo.test(input.repositoryUrl)) {
        throw Object.assign(new Error(), { status: 403 });
      }

      const result = checked(
        z
          .object({
            projectId: id,
            imported: z.object({ files, defaultBranch: z.string().min(1), remoteUrl: z.string() }).strict(),
          })
          .strict(),
        await call('importReserved', input),
      );

      const canonical = input.repositoryUrl.endsWith('.git') ? input.repositoryUrl : input.repositoryUrl + '.git';

      if (!/^https:\/\/github\.com\/[\w-]+\/[\w.-]+\.git$/.test(canonical) || result.imported.remoteUrl !== canonical) {
        throw unavailable();
      }

      return result;
    },
    async authorizeRecovery(scope) {
      // Authenticated peer must affirm the complete server-derived tuple.
      const result = checked(
        z
          .object({
            authorized: z.literal(true),
            scope: z
              .object({
                reservationId: id,
                projectId: id,
                actorId: z.string(),
                organizationId: z.string(),
                connectionId: z.string(),
                fullName: z.string(),
                repositoryId: repoId,
                installationId: repoId,
                permission: z.enum(['read', 'write']),
              })
              .strict(),
          })
          .strict(),
        await call('authorizeRecovery', scope),
      );

      if (Object.entries(scope).some(([k, v]) => result.scope[k as keyof typeof scope] !== v)) {
        throw unavailable();
      }
    },
    async activate() {
      throw unavailable();
    }, // Finalization takes place in the API database transaction.
    async push(input) {
      const result = checked(
        z.object({ pushed: z.literal(true), branch: z.string() }).strict(),
        await call('push', input),
      );

      if (result.branch !== input.branch) {
        throw unavailable();
      }

      return result;
    },
  };
}
