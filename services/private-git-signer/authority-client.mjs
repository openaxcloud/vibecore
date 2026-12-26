import { request } from 'node:https';

export function authorityClient(address, tls) {
  const origin = new URL(address);

  if (
    origin.protocol !== 'https:' ||
    origin.username ||
    origin.password ||
    origin.search ||
    origin.hash ||
    origin.pathname !== '/'
  ) {
    throw Error('INVALID_AUTHORITY_ORIGIN');
  }

  /*
   * An independent authority owns current ACLs and the shared consumed-nonce table.
   * Fail closed for missing bindings, timeouts, redirects and all non-200 responses.
   */
  async function attest(action, payload) {
    return new Promise((resolve, reject) => {
      const req = request(
        new URL(action, origin),
        {
          ...tls,
          method: 'POST',
          agent: false,
          minVersion: 'TLSv1.3',
          signal: AbortSignal.timeout(5000),
          headers: { 'content-type': 'application/json' },
        },
        (res) => {
          (async () => {
            if (res.statusCode !== 200) {
              res.destroy();
              throw Object.assign(new Error(), { status: [401, 403].includes(res.statusCode) ? res.statusCode : 503 });
            }

            const chunks = [];

            let size = 0;

            for await (const chunk of res) {
              size += chunk.length;

              if (size > 8192) {
                res.destroy();
                throw Error('AUTHORITY_UNAVAILABLE');
              }

              chunks.push(chunk);
            }

            return JSON.parse(Buffer.concat(chunks).toString());
          })().then(resolve, reject);
        },
      );
      req.on('error', reject);
      req.end(JSON.stringify(payload));
    });
  }

  return attest;
}
