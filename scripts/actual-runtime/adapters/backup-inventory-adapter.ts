import { existsSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { collectCleanupCandidates, collectDriveRotationCandidates } from '../application/collect-backup-candidates.ts';
import type { BackupInventoryPort } from '../application/collect-backup-candidates.ts';

const inventoryIO: BackupInventoryPort = { exists: existsSync, readdir, stat };

export function createBackupInventory(dailyDir: string, temporaryClients: readonly string[]) {
  return {
    collectCleanupCandidates: (referenceTimeMs: number) =>
      collectCleanupCandidates(inventoryIO, dailyDir, temporaryClients, referenceTimeMs),
    collectDriveRotationCandidates: (dailyRoot: string, monthlyRoot: string, keepDaily = 30, keepMonthly = 12) =>
      collectDriveRotationCandidates(inventoryIO, dailyRoot, monthlyRoot, keepDaily, keepMonthly),
  };
}
