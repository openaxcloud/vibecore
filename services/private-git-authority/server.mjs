import { createServer } from 'node:https';

export function createAuthorityServer({ tls, signerFingerprint, transportFingerprint, authority }) {
  if (!signerFingerprint || !transportFingerprint || signerFingerprint === transportFingerprint || !authority) {
    throw new Error();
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

        const peer = req.socket.getPeerCertificate().fingerprint256;
        const enrollment = req.url === '/v1/private-git/confirm-enrollment';
        const confirm = enrollment || req.url === '/v1/private-git/confirm-recovery';
        const issue = req.url === '/v1/private-git/issue' || confirm;

        if (
          !req.socket.authorized ||
          req.method !== 'POST' ||
          (!issue && !['/v1/private-git/authorize', '/v1/private-git/consume'].includes(req.url)) ||
          peer !== (issue ? transportFingerprint : signerFingerprint)
        ) {
          res.writeHead(403).end();
          return;
        }

        const chunks = [];

        let size = 0;

        for await (const chunk of req) {
          size += chunk.length;

          if (size > 8192) {
            res.writeHead(413).end();
            return;
          }

          chunks.push(chunk);
        }

        const input = JSON.parse(Buffer.concat(chunks).toString());

        let result;

        if (issue) {
          if (typeof input?.commandId !== 'string' || input.commandId.length > 128 || Object.keys(input).length !== 1) {
            res.writeHead(400).end();
            return;
          }

          result = confirm
            ? await (enrollment
                ? authority.confirmEnrollment(input.commandId)
                : authority.confirmRecovery(input.commandId))
            : { grant: await authority.issue(input.commandId) };
        } else if (req.url.endsWith('/consume')) {
          result = { consumed: await authority.consume(input) };
        } else {
          result = await authority.authorize(input);
        }

        res
          .writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
          .end(JSON.stringify(result));
      } catch (error) {
        res.writeHead([401, 403].includes(error?.status) ? error.status : 503, { 'cache-control': 'no-store' }).end();
      }
    },
  );
  server.maxConnections = 8;
  server.requestTimeout = 10000;

  return server;
}
