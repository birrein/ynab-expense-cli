#!/usr/bin/env node
// Daily Actual Budget backup & retention manager.
// Exports Finanzas CLP/USD (.zip), state.json, and consistent SQLite/blob copies (excluding YNAB archives)
// to Google Drive without pruning backups or other runs' evidence.
import { join } from 'node:path';
import { BUDGETS } from './actual-daily-policy.mjs';
import { createBackupInventory } from './actual-runtime/adapters/backup-inventory-adapter.ts';
import { createBackupManifest } from './actual-runtime/adapters/backup-manifest-adapter.ts';
import { createBackupIO } from './actual-runtime/adapters/backup-io-adapter.ts';
import { createBackupLease } from './actual-runtime/adapters/backup-lease-adapter.ts';
import { createBackupRuntime } from './actual-runtime/adapters/backup-runtime-adapter.ts';

const pilotDir = process.env.ACTUAL_PILOT_DIR || '/Users/birrein/Actual-pilot';
const dailyDir = process.env.ACTUAL_DAILY_DIR || join(pilotDir, 'daily');
const serverDataDir = process.env.ACTUAL_DATA_DIR || join(pilotDir, 'data');
const serverFilesDir = process.env.ACTUAL_SERVER_FILES || join(pilotDir, 'server-files');
const userFilesDir = process.env.ACTUAL_USER_FILES || join(pilotDir, 'user-files');
const backupDest = process.env.ACTUAL_BACKUP_DEST || '/Users/birrein/Library/CloudStorage/GoogleDrive-birrein@gmail.com/Mi unidad/Backups/ActualBudget';
const apiPath = process.env.ACTUAL_API_PATH || new URL('./actual-runtime/node_modules/@actual-app/api/dist/index.js', import.meta.url).href;
const serverURL = process.env.ACTUAL_SERVER_URL || 'http://127.0.0.1:5006';

const args = process.argv.slice(2);
const hasFlag = flag => args.includes(flag);
const getOption = flag => {
  const idx = args.indexOf(flag);
  return idx >= 0 ? args[idx + 1] : null;
};

const todaySantiago = () =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Santiago',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());

const temporaryClients = [];
const owner = createBackupLease(dailyDir, temporaryClients);

const { sqliteVacuumInto, resolveActiveFileIds, exportActiveBudgets } = createBackupIO({
  apiPath, dailyDir, serverURL, budgets: () => BUDGETS, temporaryClients,
});

const { collectCleanupCandidates, collectDriveRotationCandidates } = createBackupInventory(dailyDir, temporaryClients);

const buildManifest = createBackupManifest(() => BUDGETS);

const run = createBackupRuntime(
  { dailyDir, serverDataDir, serverFilesDir, userFilesDir, backupDest },
  { owner, budgets: () => BUDGETS, sqliteVacuumInto, resolveActiveFileIds, exportActiveBudgets,
    collectCleanupCandidates, collectDriveRotationCandidates, buildManifest },
);

try {
  const commit = hasFlag('--commit');
  const force = hasFlag('--force');
  const dateStr = getOption('--date') || todaySantiago();
  const result = await run({ commit, force, dateStr });
  console.log(JSON.stringify(result, null, 2));
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
} finally {
  await owner.cleanup();
}
