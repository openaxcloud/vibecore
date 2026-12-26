import { createHash, X509Certificate } from 'node:crypto';
import { request } from 'node:https';
import { checkServerIdentity, createSecureContext } from 'node:tls';

const limit = 32 * 1024 * 1024;
const unavailable = () => Object.assign(new Error(), { code: 'PRIVATE_GIT_UNAVAILABLE', status: 503 });
const forbidden = () => Object.assign(new Error(), { code: 'GITHUB_REQUEST_FORBIDDEN', status: 403 });

interface Peer {
  origin: string;
  fingerprint: string;
  key: Buffer;
  cert: Buffer;
  ca: Buffer;
}

async function collect(input: AsyncIterable<Uint8Array> | Iterable<Uint8Array>) {
  const chunks: Uint8Array[] = [];

  let size = 0;

  for await (const chunk of input) {
    size += chunk.byteLength;

    if (size > limit) {
      throw Object.assign(new Error(), { status: 413 });
    }

    chunks.push(chunk);
  }

  return Buffer.concat(chunks);
}

// Only the API's dedicated client identity enters this adapter.
export function privateGitWireClient(peer: Peer) {
  const origin = new URL(peer.origin);

  if (
    origin.protocol !== 'https:' ||
    origin.username ||
    origin.password ||
    origin.pathname !== '/' ||
    origin.search ||
    origin.hash ||
    !/^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(peer.fingerprint) ||
    new X509Certificate(peer.cert).fingerprint256 === peer.fingerprint
  ) {
    throw unavailable();
  }

  const tls = { key: peer.key, cert: peer.cert, ca: peer.ca, minVersion: 'TLSv1.3' as const };
  createSecureContext(tls);

  async function exchange(
    path: '/ready' | '/v1/git' | '/v1/confirm-recovery' | '/v1/confirm-enrollment',
    body?: Buffer,
    id?: string,
  ) {
    return new Promise<{ data: Buffer; type?: string }>((resolve, reject) => {
      const req = request(
        new URL(path, origin),
        {
          method: path === '/ready' ? 'GET' : 'POST',
          ...tls,
          rejectUnauthorized: true,
          agent: false,
          signal: AbortSignal.timeout(30000),
          checkServerIdentity: (name, cert) =>
            checkServerIdentity(name, cert) || (cert.fingerprint256 !== peer.fingerprint ? unavailable() : undefined),
          headers: id ? { 'x-command-id': id } : {},
        },
        (res) => {
          if (res.statusCode !== (path === '/v1/git' ? 200 : 204)) {
            res.destroy();
            reject(
              Object.assign(new Error(), {
                status: [401, 403, 413, 502].includes(res.statusCode ?? 0) ? res.statusCode : 503,
              }),
            );

            return;
          }

          collect(res).then(
            (data) => resolve({ data, type: res.headers['content-type'] }),
            () => reject(unavailable()),
          );
        },
      );
      req.on('error', () => reject(unavailable()));
      req.end(body);
    });
  }

  async function ready() {
    await exchange('/ready');
  }

  return {
    ready,
    async confirmEnrollment(admit: () => Promise<string>) {
      await ready();
      await exchange('/v1/confirm-enrollment', undefined, await admit());
    },
    async confirmRecovery(admit: () => Promise<string>) {
      await ready();
      await exchange('/v1/confirm-recovery', undefined, await admit());
    },
    forOperation(
      remote: string,
      op: 'clone' | 'push',
      admit: (phase: 'rpc' | 'discovery', digest: string) => Promise<string>,
    ) {
      if (!/^https:\/\/github\.com\/[A-Za-z0-9-]+\/[A-Za-z0-9_][A-Za-z0-9_.-]*\.git$/.test(remote)) {
        throw forbidden();
      }

      const service = op === 'push' ? 'git-receive-pack' : 'git-upload-pack';

      return {
        async request(r: { url: string; method?: string; body?: AsyncIterable<Uint8Array> | Iterable<Uint8Array> }) {
          const discovery = r.method === 'GET' && r.url === remote + '/info/refs?service=' + service;

          if (!discovery && !(r.method === 'POST' && r.url === remote + '/' + service)) {
            throw forbidden();
          }

          const body = await collect(r.body ?? []);

          if (discovery && body.length) {
            throw forbidden();
          }

          // Verify both peers and the caller certificate before writing a one-use command.
          await ready();

          const id = await admit(discovery ? 'discovery' : 'rpc', createHash('sha256').update(body).digest('hex'));

          if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
            throw unavailable();
          }

          const reply = await exchange('/v1/git', body, id);
          const type = 'application/x-' + service + (discovery ? '-advertisement' : '-result');

          if (reply.type !== type) {
            throw unavailable();
          }

          return {
            url: r.url,
            method: r.method,
            statusCode: 200,
            statusMessage: 'OK',
            headers: { 'content-type': type },
            body: [reply.data],
          };
        },
      };
    },
  };
}
