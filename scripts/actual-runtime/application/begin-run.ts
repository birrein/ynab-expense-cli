import assert from 'node:assert/strict';
import { nextWindows } from '../domain/daily-windows.ts';
import type { DailyState, DailyWindows } from '../../actual-daily-policy.mjs';

export interface DailyStateStore {
  read(): Promise<DailyState>;
  writeAtomically(state: DailyState): Promise<void>;
}

export interface ExclusiveLock {
  runExclusive<T>(operation: () => Promise<T>): Promise<T>;
}

export interface BeginRunClock {
  today(): string;
  startedAt(): string;
}

export interface IdGenerator {
  create(): string;
}

export interface BeginRunPorts {
  stateStore: DailyStateStore;
  lock: ExclusiveLock;
  clock: BeginRunClock;
  idGenerator: IdGenerator;
}

export interface ActiveRun {
  id: string;
  startedAt: string;
  windows: DailyWindows;
}

export async function beginRun({ stateStore, lock, clock, idGenerator }: BeginRunPorts): Promise<ActiveRun> {
  return lock.runExclusive(async () => {
    const state = await stateStore.read();
    assert(!state.activeRun, 'An execution is already active; inspect it before recovery');
    const activeRun = {
      id: idGenerator.create(),
      startedAt: clock.startedAt(),
      windows: nextWindows(clock.today(), state),
    };
    state.activeRun = activeRun;
    await stateStore.writeAtomically(state);
    return activeRun;
  });
}
