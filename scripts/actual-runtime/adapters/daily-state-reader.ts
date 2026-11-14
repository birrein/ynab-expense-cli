import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import type { DailyState } from '../../actual-daily-policy.mjs';
import type { StateReader } from '../application/get-status.ts';
import type { DailyStateStore, ExclusiveLock } from '../application/begin-run.ts';
import type { JsonFileReader } from '../application/finish-run.ts';

export const dailyRoot = process.env.ACTUAL_DAILY_DIR || '/Users/birrein/Actual-pilot/daily';
export const dailyStatePath = `${dailyRoot}/state.json`;

async function readState(path: string): Promise<DailyState> {
  return JSON.parse(await readFile(path, 'utf8')) as DailyState;
}

export const readDailyState = (): Promise<DailyState> => readState(dailyStatePath);

export const dailyReportReader: JsonFileReader = {
  async read(path) {
    return JSON.parse(await readFile(path as string, 'utf8')) as unknown;
  },
};

export function createDailyStateReader(path: string = dailyStatePath): StateReader {
  return { read: () => readState(path) };
}

async function writeStateAtomically(path: string, state: DailyState): Promise<void> {
  const temporaryPath = `${path}.${randomUUID()}`;
  await writeFile(temporaryPath, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  await rename(temporaryPath, path);
}

export function createDailyStateStore(path: string = dailyStatePath): DailyStateStore {
  return {
    read: () => readState(path),
    writeAtomically: state => writeStateAtomically(path, state),
  };
}

export const dailyStateStore = createDailyStateStore();

export const dailyWriteLock: ExclusiveLock = {
  async runExclusive<T>(operation: () => Promise<T>): Promise<T> {
    const lockPath = `${dailyRoot}/write.lock`;
    await mkdir(lockPath, { mode: 0o700 }); // EEXIST remains a hard stop; never silently steal a lock.
    try {
      return await operation();
    } finally {
      await rm(lockPath, { recursive: true });
    }
  },
};
