import assert from 'node:assert/strict';
import type { DailyStateStore, ExclusiveLock } from './begin-run.ts';
import { assertReviewedWindow } from '../../actual-daily-policy.mjs';

interface DailyWindow {
  to: string;
}

interface ActiveRun {
  id: string;
  windows: Record<string, DailyWindow | null>;
  [key: string]: unknown;
}

interface FinishRunReport {
  reviewed: unknown[];
  completeSearch?: unknown;
  [key: string]: unknown;
}

export interface JsonFileReader {
  read(path: string | null | undefined): Promise<unknown>;
}

export interface FinishRunClock {
  finishedAt(): string;
}

export interface FinishRunPorts {
  args: readonly string[];
  stateStore: DailyStateStore;
  lock: ExclusiveLock;
  reportReader: JsonFileReader;
  clock: FinishRunClock;
}

function option(args: readonly string[], name: string): string | null | undefined {
  const index = args.indexOf(name);
  return index < 0 ? null : args[index + 1];
}

export async function finishRun({ args, stateStore, lock, reportReader, clock }: FinishRunPorts): Promise<{ saved: true }> {
  return lock.runExclusive(async () => {
    const state = await stateStore.read();
    const activeRun = state.activeRun as ActiveRun | null | undefined;
    assert(activeRun && activeRun.id === option(args, '--run-id'), 'Run lease missing or owned by another execution');

    const report = await reportReader.read(option(args, '--file')) as FinishRunReport;
    assert(Array.isArray(report.reviewed), 'Explicit reviewed windows required');
    for (const kind of report.reviewed) {
      assertReviewedWindow(kind);
      const window = activeRun.windows[kind];
      assert(window, 'No window for ' + kind);
      assert(report.completeSearch === true, 'Search pagination must be complete');
      state[kind === 'daily' ? 'dailyThrough' : 'backfillThrough'] = window.to;
    }

    const runs = state.runs as unknown[];
    runs.push({
      ...activeRun,
      finishedAt: clock.finishedAt(),
      report,
    });
    state.activeRun = null;
    await stateStore.writeAtomically(state);
    return { saved: true };
  });
}
