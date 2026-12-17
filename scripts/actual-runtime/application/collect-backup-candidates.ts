import { join } from 'node:path';

export interface BackupInventoryPort {
  exists(path: string): boolean;
  readdir(path: string): Promise<string[]>;
  stat(path: string): Promise<{ mtimeMs: number }>;
}

export async function collectCleanupCandidates(
  io: BackupInventoryPort, dailyDir: string, temporaryClients: readonly string[], referenceTimeMs: number,
) {
  const sevenDaysMs = 7 * 86400 * 1000;
  const cutoffMs = referenceTimeMs - sevenDaysMs;
  const localBackupsToDelete: string[] = [];
  const staleClientsToDelete: string[] = [];
  const staleSnapshotsToDelete: string[] = [];

  const txBackupsRoot = join(dailyDir, 'backups');
  if (io.exists(txBackupsRoot)) {
    const entries = await io.readdir(txBackupsRoot);
    for (const name of entries) {
      if (name.startsWith('.')) continue;
      const fullPath = join(txBackupsRoot, name);
      const m = /^(\d{10,})-(CLP|USD)$/.exec(name);
      const itemTimeMs = m ? Number(m[1]) : (await io.stat(fullPath)).mtimeMs;
      if (itemTimeMs < cutoffMs) {
        localBackupsToDelete.push(fullPath);
      }
    }
  }

  if (io.exists(dailyDir)) {
    const entries = await io.readdir(dailyDir);
    for (const name of entries) {
      const fullPath = join(dailyDir, name);
      if (name.startsWith('client-') && !temporaryClients.includes(fullPath)) {
        const st = await io.stat(fullPath);
        if (st.mtimeMs < cutoffMs) {
          staleClientsToDelete.push(fullPath);
        }
      } else if (/^snapshot-(CLP|USD)-\d+\.json$/.test(name)) {
        const st = await io.stat(fullPath);
        if (st.mtimeMs < cutoffMs) {
          staleSnapshotsToDelete.push(fullPath);
        }
      }
    }
  }

  return { localBackupsToDelete, staleClientsToDelete, staleSnapshotsToDelete };
}

export async function collectDriveRotationCandidates(
  io: BackupInventoryPort, dailyRoot: string, monthlyRoot: string, keepDaily = 30, keepMonthly = 12,
) {
  const dailyToDelete: string[] = [];
  const monthlyToDelete: string[] = [];

  if (io.exists(dailyRoot)) {
    const dirs = (await io.readdir(dailyRoot))
      .filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d))
      .sort();
    if (dirs.length > keepDaily) {
      for (const oldDir of dirs.slice(0, dirs.length - keepDaily)) {
        dailyToDelete.push(join(dailyRoot, oldDir));
      }
    }
  }

  if (io.exists(monthlyRoot)) {
    const dirs = (await io.readdir(monthlyRoot))
      .filter(d => /^\d{4}-\d{2}$/.test(d))
      .sort();
    if (dirs.length > keepMonthly) {
      for (const oldDir of dirs.slice(0, dirs.length - keepMonthly)) {
        monthlyToDelete.push(join(monthlyRoot, oldDir));
      }
    }
  }

  return { dailyToDelete, monthlyToDelete };
}
