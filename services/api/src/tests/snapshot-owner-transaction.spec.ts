import { describe, expect, it, vi } from 'vitest';
import { PrismaApiStore } from '../prisma-store.js';

describe('manual snapshot reservation', () => {
  it.each([true, false])('checks the authorized project under both locks (still current: %s)', async (current) => {
    const authorizedProject = { projectId: 'fixture-project', organizationId: 'fixture-org' };
    const instance = { id: 'fixture-instance', ...authorizedProject, environment: 'development', status: 'ACTIVE' };
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([]),
      databaseInstance: { findUniqueOrThrow: vi.fn().mockResolvedValue(instance) },
      project: { findFirst: vi.fn().mockResolvedValue(current ? { id: instance.projectId } : null) },
      databaseRestoreExecution: { findUnique: vi.fn().mockResolvedValue(null) },
      systemSetting: { findUnique: vi.fn().mockResolvedValue(null) },
      databaseSnapshot: { create: vi.fn().mockResolvedValue({ id: 'snapshot', createdAt: new Date() }) },
    };
    const store = new PrismaApiStore({ $transaction: (callback: (client: typeof tx) => unknown) => callback(tx) } as never);
    const reservation = store.createDatabaseSnapshot({ databaseInstanceId: instance.id, kind: 'manual', authorizedProject });
    if (current) await reservation;
    else await expect(reservation).rejects.toMatchObject({ code: 'RESTORE_INSTANCE_CHANGED' });
    expect(tx.project.findFirst).toHaveBeenCalledWith({
      where: { id: instance.projectId, organizationId: instance.organizationId, deletedAt: null, runtimeDeletionPending: false },
      select: { id: true },
    });
    expect(tx.$queryRaw.mock.invocationCallOrder[1]).toBeLessThan(tx.project.findFirst.mock.invocationCallOrder[0]);
    expect(tx.databaseSnapshot.create).toHaveBeenCalledTimes(current ? 1 : 0);
  });
});
