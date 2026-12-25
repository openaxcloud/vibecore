import { BackupPaused } from '@vibecore/database';

export async function backupDelivery(send: () => Promise<{ applied: boolean }>) {
  try {
    return (await send()).applied ? 'submitted' : 'unconfirmed';
  } catch (error) {
    return error instanceof BackupPaused ? 'paused' : 'unconfirmed';
  }
}
