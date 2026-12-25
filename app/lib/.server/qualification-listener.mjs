// Imported only by the dedicated process. Credentials are supplied by platform mounts.
import { readFile } from 'node:fs/promises';
import { importSPKI } from 'jose';
import pg from 'pg';
import { verifyQualificationAttestation } from '#qualification-attestation';

const mount = process.env.QUALIFICATION_MOUNT ?? '/run/vibecore/qualification';
const read = async (name) => (await readFile(mount + '/' + name, 'utf8')).trim();

export function createDedicatedHandler(build, reactHandler) {
  let active;

  return async (req, res) => {
    res.set('Cache-Control', 'no-store');

    if (
      req.method !== 'POST' ||
      req.originalUrl !== '/internal/qualification/chat' ||
      req.headers.cookie !== undefined ||
      !req.headers.authorization?.startsWith('Bearer vcq1.')
    ) {
      return res.sendStatus(403);
    }

    try {
      if (build.routes?.['routes/api.chat']?.module?.handle?.signedQualification !== 1) {
        return res.sendStatus(503);
      }

      const checkGate = async () => {
        const snapshot = await read('release.json');
        verifyQualificationAttestation(
          'web',
          snapshot,
          await read('approval.sig'),
          process.env.QUALIFICATION_ATTESTOR_PUBLIC_KEY,
        );

        const gate = JSON.parse(snapshot);

        if (
          !/^sha256:[0-9a-f]{64}$/.test(gate.digest) ||
          gate.digest !== process.env.QUALIFICATION_IMAGE_DIGEST ||
          !Number.isSafeInteger(gate.expires) ||
          gate.expires <= Date.now() ||
          ![gate.account, gate.organization, gate.project, gate.run].every((v) => typeof v === 'string' && v.trim())
        ) {
          throw Object.assign(new Error(), { code: 'QUALIFICATION_GATE_CLOSED' });
        }

        return JSON.stringify([gate.digest, gate.account, gate.organization, gate.project, gate.run, gate.expires]);
      };

      const stamp = await checkGate();
      const [, account, organization, project, run] = JSON.parse(stamp);

      const readSettings = () =>
        Promise.all(['gateway-url', 'session-public.pem', 'gateway-token', 'registry-dsn'].map(read));

      const settings = await readSettings();

      if (active && settings.some((value, i) => value !== active.settings[i])) {
        return res.sendStatus(503);
      }

      if (!active) {
        const endpoint = new URL(settings[0]);

        if (
          endpoint.protocol !== 'https:' ||
          !endpoint.hostname.endsWith('.svc.cluster.local') ||
          endpoint.host !== process.env.QUALIFICATION_GATEWAY_HOST ||
          endpoint.username ||
          endpoint.password ||
          endpoint.search ||
          endpoint.hash ||
          endpoint.pathname !== '/internal/qualification/messages'
        ) {
          return res.sendStatus(503);
        }

        const verificationKey = await importSPKI(settings[1], 'EdDSA');
        const token = settings[2];
        const connectionString = settings[3];

        if (!/^vqgw1\.[a-f0-9]{64}$/.test(token) || !connectionString) {
          return res.sendStatus(503);
        }

        active ??= {
          settings,
          verificationKey,
          endpoint,
          token,
          db: new pg.Pool({ connectionString, max: 2, connectionTimeoutMillis: 3000 }),
        };
        active.db.on('error', () => {}); // Never log credentials from a driver error.
      }

      if (settings.some((value, i) => value !== active.settings[i])) {
        return res.sendStatus(503);
      }

      const q = {
        account,
        organization,
        project,
        run,
        db: active.db,
        dedicatedSession: { verificationKey: active.verificationKey },
        dispatch: async (proof) => {
          if (
            stamp !== (await checkGate()) ||
            (await readSettings()).some((value, i) => value !== active.settings[i])
          ) {
            throw Object.assign(new Error(), { code: 'QUALIFICATION_GATE_CLOSED' });
          }

          return fetch(active.endpoint, {
            method: 'POST',
            redirect: 'error',
            signal: AbortSignal.timeout(120000),
            headers: { authorization: 'Bearer ' + active.token, 'content-type': 'application/json' },
            body: JSON.stringify(proof),
          });
        },
      };
      req.url = '/api/chat';

      // The React Router Express adapter constructs its Fetch Request from originalUrl.
      req.originalUrl = '/api/chat';

      return await reactHandler({
        build,
        mode: 'production',
        getLoadContext: () => ({ isolatedAnthropicQualification: q }),
      })(req, res, () => {
        if (!res.headersSent) {
          res.sendStatus(503);
        } else {
          res.end();
        }
      });
    } catch {
      if (!res.headersSent) {
        return res.sendStatus(503);
      }

      return res.end();
    }
  };
}
