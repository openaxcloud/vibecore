import type { DatabaseClient, Prisma } from './index.js';

export const backupPausePrefix = 'cnpg.backup.pause.v1/';
type Tx = Prisma.TransactionClient;
type Target = { projectId: string; instanceId: string; environment: string };

export class BackupScopeError extends Error {
  constructor(readonly code: 'INVALID_BACKUP_PAUSE_SCOPE' | 'BACKUP_SCOPE_UNKNOWN') {
    super(code);
  }
}

export class BackupPaused extends Error {
  readonly code = 'BACKUP_CREATION_PAUSED';
  readonly statusCode = 409;
  constructor() {
    super('BACKUP_CREATION_PAUSED');
  }
}

// Called after acquiring Project and DatabaseInstance, in that order.
export async function requireBackupAdmission(tx: Tx, target: Target) {
  const row = await tx.systemSetting.findUnique({ where: { key: backupPausePrefix + target.instanceId } });

  if (!row) {
    return;
  }

  const gate = row.value as (Partial<Target> & { paused?: boolean }) | null;

  if (
    gate?.projectId !== target.projectId ||
    gate.instanceId !== target.instanceId ||
    gate.environment !== target.environment ||
    typeof gate.paused !== 'boolean' ||
    Object.keys(gate).length !== 4
  ) {
    throw new BackupScopeError('INVALID_BACKUP_PAUSE_SCOPE');
  }

  if (gate.paused) {
    throw new BackupPaused();
  }
}

export async function lockBackupTarget(tx: Tx, target: Target) {
  await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${target.projectId} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "DatabaseInstance" WHERE id = ${target.instanceId} FOR UPDATE`;

  const db = await tx.databaseInstance.findUnique({
    where: { id: target.instanceId },
    select: { projectId: true, environment: true, status: true, activeTargetRef: true },
  });

  if (!db || db.projectId !== target.projectId || db.environment !== target.environment) {
    throw new BackupScopeError('INVALID_BACKUP_PAUSE_SCOPE');
  }

  return db;
}

export async function setBackupPause(tx: Tx, key: string, value: unknown) {
  const gate = value as (Partial<Target> & { paused?: boolean }) | null;

  if (
    !gate ||
    typeof gate.instanceId !== 'string' ||
    !gate.instanceId ||
    key !== backupPausePrefix + gate.instanceId ||
    typeof gate.projectId !== 'string' ||
    !gate.projectId ||
    (gate.environment !== 'development' && gate.environment !== 'production') ||
    typeof gate.paused !== 'boolean' ||
    Object.keys(gate).length !== 4
  ) {
    throw new BackupScopeError('INVALID_BACKUP_PAUSE_SCOPE');
  }

  const data = {
    projectId: gate.projectId,
    instanceId: gate.instanceId,
    environment: gate.environment,
    paused: gate.paused,
  };
  await lockBackupTarget(tx, data);

  return tx.systemSetting.upsert({ where: { key }, create: { key, value: data }, update: { value: data } });
}

// Derive the target from the actual cluster. Labels cannot redirect the decision.
export async function checkBackupCreation(prisma: DatabaseClient, cluster: string, expectedInstance?: string) {
  if (!cluster.startsWith('db-') || cluster.length > 53) {
    throw new BackupScopeError('BACKUP_SCOPE_UNKNOWN');
  }

  const suffix = cluster.slice(3);
  const candidates = [{ projectId: suffix, environment: 'development' }];

  if (suffix.endsWith('-prod')) {
    candidates.push({ projectId: suffix.slice(0, -5), environment: 'production' });
  }

  await prisma.$transaction(async (tx) => {
    const rows = await tx.databaseInstance.findMany({
      where: { OR: candidates },
      select: { id: true, projectId: true, environment: true },
    });

    const row = rows[0];

    if (rows.length !== 1 || !row || (expectedInstance !== undefined && row.id !== expectedInstance)) {
      throw new BackupScopeError('BACKUP_SCOPE_UNKNOWN');
    }

    const target = { instanceId: row.id, projectId: row.projectId, environment: row.environment };
    const current = await lockBackupTarget(tx, target);

    if (current.status !== 'ACTIVE' || current.activeTargetRef !== null) {
      throw new BackupScopeError('BACKUP_SCOPE_UNKNOWN');
    }

    await requireBackupAdmission(tx, target);
  });
}
