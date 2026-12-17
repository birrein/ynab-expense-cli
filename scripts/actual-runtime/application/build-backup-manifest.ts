import { join } from 'node:path';

export interface BackupFileHash {
  size: number;
  sha256: string;
}

export interface BackupManifestPort<Budgets> {
  sha256File(path: string): Promise<BackupFileHash>;
  createdAt(): string;
  budgets(): Budgets;
}

export async function buildBackupManifest<Budgets>(
  io: BackupManifestPort<Budgets>, baseDir: string, dateStr: string, relativePaths: string[],
) {
  const files: { path: string; size: number; sha256: string }[] = [];
  for (const rel of relativePaths.sort()) {
    const info = await io.sha256File(join(baseDir, rel));
    files.push({ path: rel, size: info.size, sha256: info.sha256 });
  }
  return {
    version: 1,
    date: dateStr,
    createdAt: io.createdAt(),
    budgets: io.budgets(),
    files,
  };
}
