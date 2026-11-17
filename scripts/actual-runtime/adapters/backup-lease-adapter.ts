import { existsSync } from 'node:fs';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createBackupLeaseOwner } from '../application/backup-lease-owner.ts';

export function createBackupLease(dailyDir: string, temporaryClients: string[]) {
  const lockPath = join(dailyDir, 'write.lock');
  const statePath = join(dailyDir, 'state.json');
  return createBackupLeaseOwner({
    lockExists: () => existsSync(lockPath),
    stateExists: () => existsSync(statePath),
    readState: () => readFile(statePath, 'utf8'),
    pollMs: () => process.env.ACTUAL_BACKUP_POLL_MS,
    maxWaitMs: () => process.env.ACTUAL_BACKUP_MAX_WAIT_MS,
    now: () => Date.now(),
    sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
    acquireLock: () => mkdir(lockPath, { mode: 0o700 }),
    removeClient: dir => rm(dir, { recursive: true, force: true }),
    releaseLock: () => rm(lockPath, { recursive: true }),
    warn: message => console.error(message),
  }, temporaryClients);
}
