import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { buildBackupManifest } from '../application/build-backup-manifest.ts';

export async function sha256File(filePath: string) {
  const buf = await readFile(filePath);
  return {
    size: buf.length,
    sha256: createHash('sha256').update(buf).digest('hex'),
  };
}

export function createBackupManifest<Budgets>(budgets: () => Budgets) {
  return (baseDir: string, dateStr: string, relativePaths: string[]) =>
    buildBackupManifest({ sha256File, createdAt: () => new Date().toISOString(), budgets }, baseDir, dateStr, relativePaths);
}
