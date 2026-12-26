// Only an admitted API command ID and its exact Git wire body cross this boundary.
import { X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, request } from 'node:https';
import { join } from 'node:path';
import { checkServerIdentity, createSecureContext } from 'node:tls';

const limit = 32 * 1024 * 1024;
const fail = (status = 503) => Object.assign(new Error(), { code: 'PRIVATE_GIT_UNAVAILABLE', status });
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function collect(stream, maximum) {
  const parts = [];

  let size = 0;

  for await (const chunk of stream) {
    size += chunk.length;

    if (size > maximum) {
      throw fail(413);
    }

    parts.push(chunk);
  }

  return Buffer.concat(parts);
}

export async function verifyPeers({ directory, authority, signer }) {
  const read = (name) => readFileSync(join(directory, name));

  const tls = {
    ca: read('ca.crt'),
    cert: read('tls.crt'),
    key: read('tls.key'),
    minVersion: 'TLSv1.3',
    rejectUnauthorized: true,
  };
  createSecureContext(tls);

  const pins = ['api', 'authority', 'signer'].map((name) =>
    read(name + '.fingerprint')
      .toString()
      .trim(),
  );

  const own = new X509Certificate(tls.cert).fingerprint256;

  if (!pins.every((p) => /^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(p)) || new Set([...pins, own]).size !== 4) {
    throw fail();
  }

  function endpoint(address, pin) {
    const url = new URL(address);

    if (url.protocol !== 'https:' || url.pathname !== '/' || url.username || url.password || url.search || url.hash) {
      throw fail();
    }

    const options = {
      ...tls,
      host: url.hostname,
      port: Number(url.port || 443),
      checkServerIdentity: (name, cert) =>
        checkServerIdentity(url.hostname, cert) || (cert.fingerprint256 !== pin ? fail() : undefined),
    };

    return options;
  }

  const issuer = endpoint(authority, pins[1]);
  const gateway = endpoint(signer, pins[2]);

  function probe(peer) {
    return new Promise((resolve, reject) => {
      const req = request(
        { ...peer, path: '/ready', method: 'GET', agent: false, signal: AbortSignal.timeout(3000) },
        (res) => {
          res.destroy();

          if (res.statusCode === 204) {
            resolve();
          } else {
            reject(fail());
          }
        },
      );
      req.once('error', reject);
      req.end();
    });
  }

  const ready = () => Promise.all([probe(issuer), probe(gateway)]);
  await ready();

  return { issuer, gateway, ready, tls, apiPin: pins[0] };
}

export async function startWireSupervisor(options) {
  const { issuer, gateway, ready, tls, apiPin } = await verifyPeers(options);

  function post(peer, path, headers, data, maximum) {
    return new Promise((resolve, reject) => {
      const req = request(
        { ...peer, path, headers, method: 'POST', agent: false, signal: AbortSignal.timeout(30000) },
        (res) => {
          if (res.statusCode !== 200) {
            res.destroy();
            reject(fail([401, 403, 413, 502].includes(res.statusCode) ? res.statusCode : 503));

            return;
          }

          collect(res, maximum).then((body) => resolve({ body, type: res.headers['content-type'] }), reject);
        },
      );
      req.once('error', reject);
      req.end(data);
    });
  }

  const server = createServer({ ...tls, requestCert: true }, async (req, res) => {
    try {
      if (!req.socket.authorized || req.socket.getPeerCertificate().fingerprint256 !== apiPin) {
        throw fail(403);
      }

      if (req.method === 'GET' && req.url === '/ready') {
        await ready();
        res.writeHead(204).end();

        return;
      }

      const commandId = req.headers['x-command-id'];

      const enrollment = req.url === '/v1/confirm-enrollment';
      const confirm = enrollment || req.url === '/v1/confirm-recovery';

      if (
        req.method !== 'POST' ||
        (!confirm && req.url !== '/v1/git') ||
        typeof commandId !== 'string' ||
        !uuid.test(commandId)
      ) {
        throw fail(403);
      }

      const body = await collect(req, confirm ? 0 : limit);

      const receipt = await post(
        issuer,
        enrollment
          ? '/v1/private-git/confirm-enrollment'
          : confirm
            ? '/v1/private-git/confirm-recovery'
            : '/v1/private-git/issue',
        { 'content-type': 'application/json' },
        JSON.stringify({ commandId }),
        8192,
      );

      if (confirm) {
        if (JSON.parse(receipt.body.toString()).confirmed !== commandId) {
          throw fail();
        }

        res.writeHead(204, { 'cache-control': 'no-store' }).end();

        return;
      }

      const { grant } = JSON.parse(receipt.body.toString());

      if (typeof grant !== 'string' || !/^[\w-]+\.[\w-]+$/.test(grant)) {
        throw fail();
      }

      const result = await post(gateway, '/v1/git', { 'x-git-grant': grant }, body, limit);

      if (!/^application\/x-git-(?:upload|receive)-pack-(?:advertisement|result)$/.test(result.type)) {
        throw fail();
      }

      res.writeHead(200, { 'content-type': result.type, 'cache-control': 'no-store' }).end(result.body);
    } catch (error) {
      res
        .writeHead([401, 403, 413, 502].includes(error?.status) ? error.status : 503, { 'cache-control': 'no-store' })
        .end();
    }
  });
  server.maxConnections = 8;
  server.requestTimeout = 30000;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, options.host, resolve);
  });

  return server;
}
