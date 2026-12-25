import { buildApiApp } from './app.js';
import { PrismaApiStore } from './prisma-store.js';
import { privateGitSupervisor } from './private-git-supervisor.js';
import { startOpenTelemetry } from './telemetry.js';

startOpenTelemetry();

const store = process.env.PRIVATE_GIT_SUPERVISOR_ENABLED === '1' ? new PrismaApiStore() : undefined;
const app = await buildApiApp(store ? { store, privateGithub: await privateGitSupervisor(store.prisma) } : {});
const port = Number(process.env.API_PORT ?? 3001);
const host = process.env.API_HOST ?? '0.0.0.0';

await app.listen({ port, host });
