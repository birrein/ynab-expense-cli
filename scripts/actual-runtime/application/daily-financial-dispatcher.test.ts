import assert from 'node:assert/strict';
import test from 'node:test';
import { createDailyFinancialDispatcher } from './daily-financial-dispatcher.ts';

test('financial dispatcher rejects an own retired-field before guard or dependency access', async () => {
  const dispatcher = createDailyFinancialDispatcher({} as Parameters<typeof createDailyFinancialDispatcher>[0]);
  await assert.rejects(dispatcher.financial({ historicalDuplicateExpenseRetirement: undefined }, true), {
    message: 'Retired historical operation: historicalDuplicateExpenseRetirement',
  });
});

test('financial dispatcher invokes the ordinary expense fallback only when no route applies', async () => {
  const calls: unknown[][] = [];
  const dispatcher = createDailyFinancialDispatcher({
    state: async () => ({ records: {}, uberCashReconstructions: {} }),
    expenseFinancial: async (candidate, commit) => { calls.push([candidate, commit]); return { action: 'fallback' }; },
  } as Parameters<typeof createDailyFinancialDispatcher>[0]);
  const candidate = { sourceId: 'ordinary-expense' };
  assert.deepEqual(await dispatcher.financial(candidate, false), { action: 'fallback' });
  assert.deepEqual(calls, [[candidate, false]]);
});
