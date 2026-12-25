/*
 * Dedicated process. Its only public operation forwards one authorized Git protocol message.
 * The transport presents mTLS plus a single-use grant issued by the project authorizer.
 */
import { createHash, verify } from 'node:crypto';
import { createServer } from 'node:https';

const limit = 32 * 1024 * 1024;
const deny = (status = 403) => Object.assign(new Error(), { status });

async function bounded(stream) {
  const chunks = [];

  let size = 0;

  for await (const chunk of stream) {
    size += chunk.length;

    if (size > limit) {
      throw deny(413);
    }

    chunks.push(Buffer.from(chunk));
  }

  return Buffer.concat(chunks);
}

function proof(header, peer, body, publicKey) {
  if (typeof header !== 'string' || header.length > 4096) {
    throw deny();
  }

  const parts = header.split('.');

  if (parts.length !== 2 || parts.some((s) => !/^[A-Za-z0-9_-]+$/.test(s))) {
    throw deny();
  }

  const [payload, signature] = parts;

  if (!verify(null, Buffer.from(payload), publicKey, Buffer.from(signature, 'base64url'))) {
    throw deny();
  }

  const g = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  const now = Math.floor(Date.now() / 1000);

  if (
    g?.aud !== 'private-git-signer-v1' ||
    g.peer !== peer ||
    !Number.isSafeInteger(g.iat) ||
    !Number.isSafeInteger(g.exp) ||
    g.iat > now ||
    g.exp <= now ||
    g.exp - g.iat > 30 ||
    !/^[a-f0-9]{64}$/.test(g.nonce) ||
    !['clone', 'push'].includes(g.op) ||
    !['discovery', 'rpc'].includes(g.phase) ||
    (g.phase === 'discovery' && body.length) ||
    g.digest !== createHash('sha256').update(body).digest('hex')
  ) {
    throw deny();
  }

  for (const field of ['actorId', 'organizationId', 'projectId', 'workspaceId', 'connectionId', 'reservationId']) {
    if (typeof g[field] !== 'string' || !g[field].length || g[field].length > 128) {
      throw deny();
    }
  }

  if (![g.installationId, g.repositoryId].every((n) => Number.isSafeInteger(n) && n > 0)) {
    throw deny();
  }

  return g;
}

export function createSigner({
  tls,
  transportFingerprint,
  authorizerKey,
  consume,
  authorize,
  installation,
  gitFetch = fetch,
}) {
  if (
    !transportFingerprint ||
    authorizerKey?.asymmetricKeyType !== 'ed25519' ||
    !installation ||
    typeof consume !== 'function' ||
    typeof authorize !== 'function'
  ) {
    throw deny(503);
  }

  const server = createServer(
    { ...tls, minVersion: 'TLSv1.3', requestCert: true, rejectUnauthorized: true },
    async (req, res) => {
      try {
        if (
          req.method === 'GET' &&
          req.url === '/ready' &&
          req.socket.authorized &&
          req.socket.getPeerCertificate().fingerprint256 === transportFingerprint
        ) {
          res.writeHead(204, { 'cache-control': 'no-store' }).end();
          return;
        }

        if (
          req.method !== 'POST' ||
          req.url !== '/v1/git' ||
          !req.socket.authorized ||
          req.socket.getPeerCertificate().fingerprint256 !== transportFingerprint
        ) {
          throw deny();
        }

        const body = await bounded(req);
        const grant = proof(req.headers['x-git-grant'], transportFingerprint, body, authorizerKey);

        // consume must be shared between replicas, durable across restarts and atomic on nonce.
        if (!(await consume(grant))) {
          throw deny();
        }

        // Recheck the current server-side binding, membership, connection and provider access.
        const current = await authorize(grant);
        const fullName = current?.fullName;

        if (
          !current ||
          current.id !== grant.repositoryId ||
          current.read !== true ||
          (grant.op === 'push' && current.write !== true) ||
          typeof fullName !== 'string' ||
          !/^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/.test(fullName) ||
          ['.', '..'].includes(fullName.split('/')[1]) ||
          fullName.endsWith('.git')
        ) {
          throw deny();
        }

        const service = grant.op === 'push' ? 'git-receive-pack' : 'git-upload-pack';
        const discovery = grant.phase === 'discovery';
        const contentType = 'application/x-' + service + (discovery ? '-advertisement' : '-result');
        const url = 'https://github.com/' + fullName + '.git/' + (discovery ? 'info/refs?service=' + service : service);

        const data = await installation.withRepositoryToken(
          grant.installationId,
          grant.repositoryId,
          grant.op === 'push' ? 'write' : 'read',
          fullName,
          () => authorize(grant),
          async (token, signal) => {
            if (Date.now() >= grant.exp * 1000) {
              throw deny();
            }

            const headers = {
              authorization: 'Basic ' + Buffer.from('x-access-token:' + token).toString('base64'),
              accept: contentType,
            };

            if (!discovery) {
              headers['content-type'] = 'application/x-' + service + '-request';
            }

            const response = await gitFetch(url, {
              method: discovery ? 'GET' : 'POST',
              headers,
              redirect: 'error',
              signal,
              ...(discovery ? {} : { body }),
            });

            if (!response.ok || response.headers.get('content-type') !== contentType || !response.body) {
              await response.body?.cancel();
              throw deny([401, 403].includes(response.status) ? response.status : 502);
            }

            return bounded(response.body);
          },
        );
        res.writeHead(200, { 'content-type': contentType, 'cache-control': 'no-store' }).end(data);
      } catch (error) {
        res
          .writeHead([401, 403, 413, 502, 503].includes(error?.status) ? error.status : 503, {
            'cache-control': 'no-store',
          })
          .end();
      }
    },
  );
  server.maxConnections = 2;
  server.requestTimeout = 30000;
  server.headersTimeout = 10000;

  return server;
}
