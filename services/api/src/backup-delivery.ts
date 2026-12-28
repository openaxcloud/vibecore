import { BackupPaused } from '@vibecore/database';

export class DailyBackupHealthRefusedBeforeIntent extends Error {
  readonly code = 'BACKUP_PROVENANCE_UNCONFIRMED';

  constructor() {
    super('BACKUP_PROVENANCE_UNCONFIRMED');
    this.name = 'DailyBackupHealthRefusedBeforeIntent';
  }
}

export async function backupDelivery(send: () => Promise<{ applied: boolean }>) {
  try {
    return (await send()).applied ? 'submitted' : 'unconfirmed';
  } catch (error) {
    if (error instanceof DailyBackupHealthRefusedBeforeIntent) {
      return 'health-refused-before-intent';
    }

    return error instanceof BackupPaused ? 'paused' : 'unconfirmed';
  }
}
