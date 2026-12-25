// Offline candidate. All adapters and the private scratch parent are server-owned.
// Scope is assembled from verified request context, never from an HTTP payload.
import { mkdtemp, rm } from 'node:fs/promises';
import fs from 'node:fs';
import { join } from 'node:path';
import git from 'isomorphic-git';
import { exportTip } from './checkout-objects.mjs';

const failure = (status, code) => Object.assign(new Error(code), { status, code });
const forbidden = () => failure(403, 'REPOSITORY_ACCESS_DENIED');
const maxBytes = 32 * 1024 * 1024;

function requireAccess(condition) {
  if (!condition) throw forbidden();
}

function canonical(name) {
  requireAccess(typeof name === 'string' && /^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/.test(name));
  const repo = name.split('/')[1];
  requireAccess(!['.', '..'].includes(repo) && !repo.endsWith('.git'));
  return 'https://github.com/' + name + '.git';
}

function checkScope(scope, binding) {
  for (const key of ['actorId', 'organizationId', 'projectId', 'workspaceId', 'connectionId']) {
    requireAccess(typeof scope[key] === 'string' && scope[key].length > 0 && scope[key] === binding?.[key]);
  }
  requireAccess(binding.active && Number.isSafeInteger(binding.repositoryId) && binding.repositoryId > 0);
  requireAccess(Number.isSafeInteger(binding.installationId) && binding.installationId > 0);
}

async function collect(source) {
  const chunks = [];
  let size = 0;
  for await (const chunk of source ?? []) {
    size += chunk.length;
    if (size > maxBytes) throw failure(413, 'GIT_TRANSFER_LIMIT');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function transfer(scope, operation, ports) {
  try {
    return await transferOnce(scope, operation, ports);
  } catch (error) {
    const status = [401, 403, 413, 503].includes(error?.status) ? error.status : 502;
    throw failure(
      status,
      status === 503 ? 'PRIVATE_GIT_UNAVAILABLE' : status === 403 ? 'REPOSITORY_ACCESS_DENIED' : 'GIT_TRANSFER_FAILED',
    );
  }
}

async function transferOnce(scope, operation, ports) {
  if (!ports?.grantStore || !ports?.provider || !ports?.scratchParent) {
    throw failure(503, 'PRIVATE_GIT_NOT_CONFIGURED');
  }
  requireAccess(['clone', 'push'].includes(operation.kind));
  const write = operation.kind === 'push';
  const permission = write ? 'write' : 'read';
  // Store must recheck organization/project membership and the workspace's canonical remote.
  const binding = await ports.grantStore(scope, permission);
  checkScope(scope, binding);
  const url = canonical(binding.fullName);
  requireAccess(binding.workspaceRemote === url && operation.remote === url);
  requireAccess(typeof operation.branch === 'string' && /^[\w-]+(?:\/[\w-]+)*$/.test(operation.branch));
  // User ACL lookup must be made as this active connection, independently of app installation rights.
  const repo = await ports.provider.userRepository(scope.connectionId, binding.repositoryId);
  requireAccess(repo.id === binding.repositoryId && repo.fullName === binding.fullName && repo.read === true);
  requireAccess(!write || repo.write === true);

  const dir = await mkdtemp(join(ports.scratchParent, 'transfer-'));
  let lease;
  try {
    lease = await ports.provider.issue(binding.installationId, {
      repository_ids: [repo.id],
      permissions: { contents: permission },
    });
    requireAccess(lease.repositoryIds?.length === 1 && lease.repositoryIds[0] === repo.id);
    requireAccess(lease.contents === permission && typeof lease.token === 'string' && lease.token.length > 0);
    const service = write ? 'git-receive-pack' : 'git-upload-pack';
    const http = {
      async request(request) {
        const discovery = request.method === 'GET' && request.url === url + '/info/refs?service=' + service;
        const rpc = request.method === 'POST' && request.url === url + '/' + service;
        requireAccess(discovery || rpc);
        const headers = new Headers({
          accept: 'application/x-' + service + (discovery ? '-advertisement' : '-result'),
        });
        if (rpc) headers.set('content-type', 'application/x-' + service + '-request');
        headers.set('authorization', 'Basic ' + Buffer.from('x-access-token:' + lease.token).toString('base64'));
        const response = await ports.fetchGit(request.url, {
          method: request.method,
          headers,
          redirect: 'error',
          signal: AbortSignal.timeout(30_000),
          ...(rpc ? { body: await collect(request.body) } : {}),
        });
        if (!response.ok) {
          await response.body?.cancel();
          throw failure(response.status === 401 ? 401 : response.status === 403 ? 403 : 502, 'GIT_REMOTE_REJECTED');
        }
        const bytes = await collect(response.body);
        return {
          url: request.url,
          method: request.method,
          statusCode: 200,
          statusMessage: 'OK',
          headers: { 'content-type': response.headers.get('content-type') ?? '' },
          body: (async function* () {
            yield bytes;
          })(),
        };
      },
    };
    const opts = { fs, dir, http, url, ref: operation.branch, singleBranch: true };
    if (!write) {
      await git.clone({ ...opts, depth: 1, noCheckout: true, noTags: true });
      const oid = await git.resolveRef({ fs, dir, ref: 'HEAD' });
      if (operation.includeObjects === true) return await exportTip(dir, oid);
      return {oid};
    }

    // Import object contents only. No .git/config, hooks, paths or commands from the workspace.
    await git.init({ fs, dir, defaultBranch: operation.branch });
    requireAccess(/^[0-9a-f]{40}$/.test(operation.oid));
    requireAccess(Array.isArray(operation.objects) && operation.objects.length <= 10000);
    let total = 0;
    for (const object of operation.objects) {
      requireAccess(['blob', 'tree', 'commit'].includes(object.type) && object.bytes instanceof Uint8Array);
      total += object.bytes.length;
      if (total > maxBytes) throw failure(413, 'GIT_TRANSFER_LIMIT');
      const oid = await git.writeObject({ fs, dir, type: object.type, object: object.bytes, format: 'content' });
      requireAccess(oid === object.oid);
    }
    await git.readCommit({ fs, dir, oid: operation.oid });
    await git.writeRef({ fs, dir, ref: 'refs/heads/' + operation.branch, value: operation.oid });
    await git.push({ ...opts, force: false });
    return { oid: operation.oid };
  } finally {
    try {
      if (lease) await ports.provider.release(lease);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}
