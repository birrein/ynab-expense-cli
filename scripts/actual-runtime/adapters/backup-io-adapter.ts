import { existsSync } from 'node:fs';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import assert from 'node:assert/strict';

export interface BackupApi {
  init(options: { serverURL: string; sessionToken: string; dataDir: string }): Promise<unknown>;
  downloadBudget(syncId: string): Promise<unknown>;
  exportBudget(): Promise<Uint8Array>;
  shutdown(): Promise<unknown>;
}

export interface BackupIOPrimitives {
  readSessionToken(): string | undefined;
  exists(path: string): boolean;
  exec(file: string, args: string[], options: { encoding: 'utf8'; stdio?: ['ignore', 'pipe', 'pipe'] }): string;
  importApi(path: string): Promise<BackupApi>;
  mkdtemp(prefix: string): Promise<string>;
  writeFile(path: string, data: Uint8Array, options: { mode: number }): Promise<void>;
}

interface BackupIOContext {
  apiPath: string;
  dailyDir: string;
  serverURL: string;
  budgets(): Readonly<Record<string, { syncId: string }>>;
  temporaryClients: string[];
}

interface ActiveFile {
  id: string;
  group_id: string;
  name: string;
}

const nodeIO: BackupIOPrimitives = {
  readSessionToken: () => process.env.ACTUAL_SESSION_TOKEN,
  exists: existsSync,
  exec: execFileSync,
  importApi: path => import(path),
  mkdtemp,
  writeFile,
};

export function createBackupIO(context: BackupIOContext, io: BackupIOPrimitives = nodeIO) {
  function getSessionToken() {
    if (io.readSessionToken()) return io.readSessionToken()!.trim();
    return io.exec(
      '/usr/bin/security',
      ['find-generic-password', '-a', 'actual-server', '-s', 'actual-budget-session-token', '-w'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
    ).trim();
  }

  function sqliteVacuumInto(srcPath: string, destPath: string) {
    assert(io.exists(srcPath), `Missing SQLite file: ${srcPath}`);
    if (io.exists(destPath)) {
      throw new Error(`Destination SQLite file already exists: ${destPath}`);
    }
    const escaped = destPath.replace(/'/g, "''");
    io.exec('/usr/bin/sqlite3', [srcPath, `VACUUM INTO '${escaped}';`], { encoding: 'utf8' });
    const check = io.exec('/usr/bin/sqlite3', [destPath, 'PRAGMA integrity_check;'], { encoding: 'utf8' }).trim();
    assert.equal(check, 'ok', `SQLite integrity check failed for ${destPath}: ${check}`);
  }

  function resolveActiveFileIds(accountDbPath: string, activeGroupIds: string[]): ActiveFile[] {
    assert(io.exists(accountDbPath), `Missing account.sqlite at ${accountDbPath}`);
    const quoted = activeGroupIds.map(id => `'${id.replace(/'/g, "''")}'`).join(',');
    const out = io.exec(
      '/usr/bin/sqlite3',
      ['-json', accountDbPath, `SELECT id, group_id, name FROM files WHERE deleted = 0 AND group_id IN (${quoted});`],
      { encoding: 'utf8' }
    ).trim();
    return out ? JSON.parse(out) : [];
  }

  async function exportActiveBudgets(destDir: string) {
    const api = await io.importApi(context.apiPath);
    const token = getSessionToken();
    for (const [currency, info] of Object.entries(context.budgets())) {
      const dataDir = await io.mkdtemp(join(context.dailyDir, 'client-backup-'));
      context.temporaryClients.push(dataDir);
      await api.init({ serverURL: context.serverURL, sessionToken: token, dataDir });
      try {
        await api.downloadBudget(info.syncId);
        const zipBuffer = await api.exportBudget();
        const zipName = `Finanzas-${currency}.zip`;
        await io.writeFile(join(destDir, zipName), zipBuffer, { mode: 0o600 });
      } finally {
        await api.shutdown();
      }
    }
  }

  return { getSessionToken, sqliteVacuumInto, resolveActiveFileIds, exportActiveBudgets };
}
