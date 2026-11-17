import { mkdir, readFile, writeFile, copyFile, cp, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { runBackup } from '../application/backup-operations.ts';
import type { BackupConfig, BackupPorts } from '../application/backup-operations.ts';

type BackupHelpers = Pick<BackupPorts,
  'owner' | 'budgets' | 'resolveActiveFileIds' | 'sqliteVacuumInto' |
  'exportActiveBudgets' | 'collectCleanupCandidates' | 'collectDriveRotationCandidates' | 'buildManifest'
>;

export function createBackupRuntime(config: BackupConfig, helpers: BackupHelpers) {
  const ports: BackupPorts = {
    ...helpers,
    join, now: () => Date.now(), exists: existsSync,
    mkdir, readFile, writeFile, copyFile, cp, rm,
  };
  return (options: { commit: boolean; force: boolean; dateStr: string }) => runBackup(config, ports, options);
}
