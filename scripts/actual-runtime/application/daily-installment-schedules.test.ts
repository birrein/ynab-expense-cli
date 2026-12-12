import test from 'node:test';
import assert from 'node:assert/strict';
import { createDailyInstallmentOperations, type DailyInstallmentDependencies, type DailyInstallmentSnapshot } from './daily-installment-schedules.ts';
import { installmentScheduleName } from '../domain/daily-policy.ts';

const candidate = {
  currency: 'CLP' as const, account: 'account', payeeName: 'Shop', category: 'category',
  purchaseDate: '2025-01-01', billingDay: 10, originalTotal: -200,
  sourceIds: ['source'], sourceId: 'source', notes: 'purchase', evidence: 'receipt', seriesKey: 'series',
  roundingAdjustment: 0,
  installments: [
    { number: 1, total: 2, date: '2025-02-10', amount: -100 },
    { number: 2, total: 2, date: '2025-03-10', amount: -100 },
  ],
};

function harness(existing = false) {
  const events: string[] = [];
  const before: DailyInstallmentSnapshot = {
    accounts: [{ id: 'account' }], categories: [{ id: 'category' }], payees: [],
    transactions: [], schedules: [], rules: [], balances: {},
  };
  if (existing) before.schedules.push(...candidate.installments.map((installment, index) => ({ id: `schedule-${index}`, name: installmentScheduleName(candidate, installment) })));
  const api = {
    shutdown: async () => { events.push('shutdown'); }, sync: async () => { events.push('sync'); },
    createPayee: async () => { events.push('createPayee'); return 'payee'; },
    createSchedule: async () => { events.push('createSchedule'); return 'schedule'; },
    getSchedules: async () => { events.push('getSchedules'); return []; },
    updateRule: async () => { events.push('updateRule'); }, updateSchedule: async () => { events.push('updateSchedule'); },
  };
  let leaseReads = 0;
  const dependencies: DailyInstallmentDependencies = {
    BUDGETS: { CLP: { syncId: 'clp-sync' }, USD: { syncId: 'usd-sync' } },
    connect: async id => { events.push(`connect:${id}`); return { api }; },
    snapshot: async () => { events.push('snapshot'); return structuredClone(before); },
    backup: async () => { events.push('backup'); return '/synthetic/backup'; },
    json: async () => { events.push('json'); },
    requireRun: async () => { events.push(`lease:${++leaseReads}`); return { records: {} }; },
    save: async () => { events.push('save'); },
    equal: (actual, expected) => { events.push('equal'); assert.deepEqual(actual, expected); },
  };
  return { operations: createDailyInstallmentOperations(dependencies), events };
}

test('native installment operations module is available', () => {
  assert.equal(typeof createDailyInstallmentOperations, 'function');
});

test('installment planning validates the candidate, reads the budget, and does not write', async () => {
  const h = harness();
  const result = await h.operations.installmentFinancial(candidate, false);
  assert.equal(result.action, 'create');
  assert.equal(result.label, 'Actual/Registered');
  assert.ok('candidate' in result);
  if ('candidate' in result) assert.equal(result.candidate, candidate);
  assert.deepEqual(h.events, ['connect:clp-sync', 'snapshot', 'shutdown']);
});

test('invalid installment candidate fails before acquiring a lease or connecting', async () => {
  const h = harness();
  await assert.rejects(h.operations.installmentFinancial({ ...candidate, originalTotal: 0 }, true), { message: 'Invalid original total' });
  assert.deepEqual(h.events, []);
});

test('committed existing installment returns unchanged after lease and schedule read, without backup or SDK writes', async () => {
  const h = harness(true);
  const result = await h.operations.installmentFinancial(candidate, true);
  assert.equal(result.action, 'existing');
  assert.deepEqual(h.events, ['lease:1', 'connect:clp-sync', 'snapshot', 'shutdown']);
});
