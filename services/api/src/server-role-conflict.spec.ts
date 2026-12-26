import { afterEach, expect, it, vi } from 'vitest';

const read = vi.hoisted(() => vi.fn(async () => { throw new Error('unexpected issuer mount read'); }));
vi.mock('@vibecore/security', () => ({ qualificationConfig: async () => ({ read }) }));
vi.mock('./app.js', () => ({ buildApiApp: vi.fn() }));
vi.mock('./prisma-store.js', () => ({ PrismaApiStore: vi.fn() }));
vi.mock('./private-git-supervisor.js', () => ({ privateGitSupervisor: vi.fn() }));
vi.mock('./telemetry.js', () => ({ startOpenTelemetry: vi.fn() }));

afterEach(() => vi.unstubAllEnvs());

it('rejects an issuer with private Git enabled before opening issuer credentials', async () => {
  vi.stubEnv('VIBECORE_QUALIFICATION_ROLE', 'issuer');
  vi.stubEnv('PRIVATE_GIT_SUPERVISOR_ENABLED', '1');
  await expect(import('./server.js')).rejects.toMatchObject({ code: 'API_ROLE_CONFLICT' });
  expect(read).not.toHaveBeenCalled();
});
