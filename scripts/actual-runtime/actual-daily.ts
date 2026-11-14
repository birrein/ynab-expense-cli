#!/usr/bin/env node
import { createAdministrativeCommandHandlers, createFinancialCommandHandlers, dispatchCommand } from './actual-daily-dispatcher.ts';
import { getStatus } from './application/get-status.ts';
import { createDailyStateReader, dailyReportReader, dailyStatePath, dailyWriteLock } from './adapters/daily-state-reader.ts';
import { santiagoCalendarClock } from './adapters/santiago-calendar-clock.ts';
import { administrativeCommandOperations, cleanupTemporaryClients, commandHandlers, financialCommandOperations } from '../actual-daily-operations.mjs';

const handlers = {
  ...commandHandlers,
  ...createAdministrativeCommandHandlers({ lock: dailyWriteLock, operations: administrativeCommandOperations }),
  ...createFinancialCommandHandlers({ candidateReader: dailyReportReader, lock: dailyWriteLock, operations: financialCommandOperations }),
  'begin-run': async () => {
    const [{ beginRun }, { dailyStateStore, dailyWriteLock }, { leaseIdGenerator }] = await Promise.all([
      import('./application/begin-run.ts'),
      import('./adapters/daily-state-reader.ts'),
      import('./adapters/lease-id-generator.ts'),
    ]);
    return beginRun({ stateStore: dailyStateStore, lock: dailyWriteLock, clock: santiagoCalendarClock, idGenerator: leaseIdGenerator });
  },
  'finish-run': async (args: readonly string[]) => {
    const [{ finishRun }, { dailyStateStore, dailyWriteLock, dailyReportReader }] = await Promise.all([
      import('./application/finish-run.ts'),
      import('./adapters/daily-state-reader.ts'),
    ]);
    return finishRun({ args, stateStore: dailyStateStore, lock: dailyWriteLock, reportReader: dailyReportReader, clock: santiagoCalendarClock });
  },
  status: () => getStatus({
    stateReader: createDailyStateReader(dailyStatePath),
    clock: santiagoCalendarClock,
  }),
};

try {
  const result = await dispatchCommand(process.argv.slice(2), handlers);
  // Preserve successful-run cleanup only after all operation checks have completed.
  await cleanupTemporaryClients();
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
