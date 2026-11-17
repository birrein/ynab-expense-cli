import assert from 'node:assert/strict';

export interface BackupLeasePorts {
  lockExists(): boolean;
  stateExists(): boolean;
  readState(): Promise<string>;
  pollMs(): string | undefined;
  maxWaitMs(): string | undefined;
  now(): number;
  sleep(ms: number): Promise<void>;
  acquireLock(): Promise<void>;
  removeClient(dir: string): Promise<void>;
  releaseLock(): Promise<void>;
  warn(message: string): void;
}

export function createBackupLeaseOwner(ports: BackupLeasePorts, temporaryClients: string[]) {
  let ownedWriteLock = false;

  async function hasActiveRun() {
    if (!ports.stateExists()) return false;
    try {
      const st = JSON.parse(await ports.readState()) as { activeRun?: unknown } | null;
      return Boolean(st && st.activeRun);
    } catch {
      return true;
    }
  }

  async function isBusy() {
    return ports.lockExists() || await hasActiveRun();
  }

  async function waitForDailyIdle() {
    const pollMs = Number(ports.pollMs()) || 15000;
    const maxWaitMs = Number(ports.maxWaitMs()) || 20 * 60 * 1000;
    const start = ports.now();
    while (await isBusy()) {
      if (ports.now() - start >= maxWaitMs) {
        return { waitedForIdleMs: ports.now() - start, proceededWithActiveRun: true };
      }
      await ports.sleep(pollMs);
    }
    return { waitedForIdleMs: ports.now() - start, proceededWithActiveRun: false };
  }

  async function acquire() {
    const idleStatus = await waitForDailyIdle();
    assert(!idleStatus.proceededWithActiveRun, 'Active run or write lock did not clear');
    await ports.acquireLock();
    ownedWriteLock = true;
    assert(!await hasActiveRun(), 'Active run started before backup acquired the lock');
    return idleStatus;
  }

  async function cleanup() {
    for (const dir of temporaryClients) {
      try {
        await ports.removeClient(dir);
      } catch (e) {
        ports.warn(`Warning: temporary client cleanup failed for ${dir}: ${(e as { message?: unknown }).message}`);
      }
    }
    if (ownedWriteLock) await ports.releaseLock();
  }

  return { acquire, isBusy, cleanup };
}
