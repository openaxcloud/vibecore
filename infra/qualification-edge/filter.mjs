// Internal auth_request endpoint. It never selects a backend or processes an application body.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { decodeJwt, decodeProtectedHeader, importSPKI, jwtVerify } from 'jose';

const issuer = 'vibecore-qualification';
const audience = 'vibecore-qualification-chat';
const type = 'vc-qualification+jwt';

export async function classifyAuthorization(value, key) {
  const token = /^Bearer\s+([^\s]+)$/i.exec(value)?.[1];
  const marked = /\bvcq1\./i.test(value);
  let compact = token;
  if (marked) compact = token?.startsWith('vcq1.') ? token.slice(5) : undefined;
  if (!marked) {
    if (!compact || compact.split('.').length !== 3) return 'ordinary';
    // Unverified claims can only add a denial. Ordinary authentication remains upstream.
    let dedicatedType = false;
    let dedicatedClaims = false;
    try {
      dedicatedType = decodeProtectedHeader(compact).typ === type;
    } catch {
      /* Not a recognized header. */
    }
    try {
      const payload = decodeJwt(compact);
      dedicatedClaims = payload.iss === issuer || [payload.aud].flat().includes(audience);
    } catch {
      /* A recognized header still requires verification. */
    }
    if (!dedicatedType && !dedicatedClaims) return 'ordinary';
  }
  try {
    const { payload } = await jwtVerify(compact, key, {
      issuer,
      audience,
      typ: type,
      algorithms: ['EdDSA'],
      maxTokenAge: 120,
      requiredClaims: ['exp', 'iat', 'sub', 'organization', 'project', 'run'],
    });
    if (
      ![payload.sub, payload.organization, payload.project, payload.run].every((s) => typeof s === 'string' && s.length)
    )
      return 'invalid';
    return 'dedicated';
  } catch {
    return 'invalid';
  }
}

export function createFilter(key) {
  return createServer(async (req, res) => {
    let status = 403;
    try {
      if (req.method === 'GET' && req.url === '/authorize') {
        const uri = req.headersDistinct['x-ordinary-uri'];
        const auth = req.headersDistinct.authorization ?? [];
        // Edge supplies its own normalized path, replacing any client header.
        if (
          uri?.length === 1 &&
          /^\/(?!\/)/.test(uri[0]) &&
          !/^\/internal\/qualification(?:\/|$)/.test(uri[0]) &&
          auth.length <= 1 &&
          (await classifyAuthorization(auth[0] ?? '', key)) === 'ordinary'
        )
          status = 204;
      }
    } catch {
      status = 503;
    }
    res.writeHead(status, { 'cache-control': 'no-store' }).end();
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.env.QUALIFICATION_EDGE_ENABLED === '1') {
    const key = await importSPKI(
      await readFile('/run/vibecore/qualification-edge/session-public.pem', 'utf8'),
      'EdDSA',
    );
    if (key.asymmetricKeyType !== 'ed25519') throw Error('Invalid verification key');
    createFilter(key).listen(3191, '127.0.0.1');
  } else if (process.env.QUALIFICATION_EDGE_ENABLED !== undefined && process.env.QUALIFICATION_EDGE_ENABLED !== '0') {
    process.exitCode = 1;
  }
}
