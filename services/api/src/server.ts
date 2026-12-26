import { buildApiApp } from './app.js';
import { PrismaApiStore } from './prisma-store.js';
import { privateGitSupervisor } from './private-git-supervisor.js';
import { startOpenTelemetry } from './telemetry.js';

if (process.env.VIBECORE_QUALIFICATION_ROLE === 'issuer' && process.env.PRIVATE_GIT_SUPERVISOR_ENABLED === '1') {
  throw Object.assign(new Error('Qualification issuer and private Git supervisor require separate processes'), {
    code: 'API_ROLE_CONFLICT',
  });
}

const { qualificationConfig } = await import('@vibecore/security');
const config = await qualificationConfig('issuer');
if (!config) startOpenTelemetry();
async function issuerOptions(c: NonNullable<typeof config>) {
  try {
    const { importPKCS8 } = await import('jose');
    const { default: pg } = await import('pg');
    const pem = await c.read('session-private.pem');
    const key = await importPKCS8(pem, 'EdDSA');
    if ((key as import('node:crypto').KeyObject).asymmetricKeyType !== 'ed25519') throw new Error();
    const pool = new pg.Pool({ connectionString: c.dsn, max: 2, connectionTimeoutMillis: 3000 });
    pool.on('error', () => {});
    return {
      qualificationIssuerOnly: true,
      qualificationGatewayExclusion: c.scope,
      qualificationSessionSigningKey: key,
      qualificationSessionLimit: { run: c.scope.run, expires: c.expires },
      qualificationAudienceRegistry: {
        query: async (sql: string, args: string[]) => {
          await c.verify();
          if ((await c.read('session-private.pem')) !== pem || (await c.read('registry-dsn')) !== c.dsn)
            throw new Error();
          return pool.query(sql, args);
        },
      },
    };
  } catch {
    throw Object.assign(new Error(), { code: 'QUALIFICATION_CONFIGURATION_REFUSED' });
  }
}
const store = !config && process.env.PRIVATE_GIT_SUPERVISOR_ENABLED === '1' ? new PrismaApiStore() : undefined;
const app = await buildApiApp(config ? await issuerOptions(config) : store ? { store, privateGithub: await privateGitSupervisor(store.prisma) } : {});
const port = config ? 3189 : Number(process.env.API_PORT ?? 3001);
if (!config && port === 3189) throw Object.assign(new Error(), { code: 'QUALIFICATION_PORT_RESERVED' });
const host = process.env.API_HOST ?? '0.0.0.0';

await app.listen({ port, host });
