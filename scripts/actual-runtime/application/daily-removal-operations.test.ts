import assert from 'node:assert/strict';
import test from 'node:test';
import { createDailyRemovalOperations, type DailyRemovalLedger } from './daily-removal-operations.ts';

const candidate = {
  currency: 'CLP', account: 'account', date: '2025-01-02', amount: -125,
  payeeName: 'Payee', transactionId: 'transaction', sourceId: 'gmail-source',
  sourceIds: ['gmail-source'], evidence: 'synthetic evidence', notes: 'synthetic notes',
};
const transaction = {
  id: 'transaction', account: 'account', date: '2025-01-02', amount: -125,
  payee: 'payee', imported_id: 'gmail:gmail-source', notes: null,
};
const before = {
  accounts: [{ id: 'account' }], transactions: [transaction], payees: [{ id: 'payee', name: 'Payee' }],
  balances: { account: 875 }, categories: [], rules: [], schedules: [],
};
const after = { ...before, transactions: [] as typeof before.transactions, balances: { account: 1000 } };

function harness(options: { commit?: boolean; state?: Record<string, unknown>; after?: typeof after; statementReserved?: boolean } = {}) {
  const events: string[] = [];
  let lease: DailyRemovalLedger = { activeRun: { id: 'run' }, records: { 'gmail-source': { owner: 'source' }, unrelated: { owner: 'other' } }, ...options.state };
  let snapshots = 0;
  const api = {
    deleteTransaction: async (id: string) => { events.push(`delete:${id}`); },
    sync: async () => { events.push('sync'); },
    shutdown: async () => { events.push('shutdown'); },
  };
  const operations = createDailyRemovalOperations({
    BUDGETS: { CLP: { syncId: 'clp-sync' } },
    requireRun: async () => { events.push('requireRun'); return lease; },
    state: async () => { events.push('state'); return lease; },
    assertNoPendingCrossCurrencyDebt: () => { events.push('crossCurrencyGuard'); },
    connect: async (syncId: string) => { events.push(`connect:${syncId}`); return { api }; },
    snapshot: async () => { events.push('snapshot'); return snapshots++ === 0 ? before : options.after ?? after; },
    backup: async (_api, currency, value) => { events.push(`backup:${currency}`); assert.deepEqual(value, before); return '/synthetic/backup'; },
    json: async (path, value) => { events.push(`json:${path}`); assert.deepEqual(value, after); },
    equal: (actual, expected, message) => { events.push(`equal:${message}`); assert.deepEqual(actual, expected); },
    save: async value => { events.push('save'); lease = value; },
    reservedStatementCreditConflict: () => options.statementReserved ?? false,
    hasPendingMixedSplit: () => false,
    mixedSplitSourceConflict: () => false,
    mixedComponentSourceConflict: () => false,
    hasPendingMixedComponent: () => false,
    uberCashReservedSourceConflict: () => false,
  });
  return { operations, events, get lease() { return lease; } };
}

test('removal plan validates candidate and transaction readback without writes', async () => {
  const h = harness();
  assert.deepEqual(await h.operations.removeCandidate(candidate, false), {
    action: 'delete', label: 'Actual/Ignore', id: 'transaction', candidate,
  });
  assert.deepEqual(h.events, ['state', 'state', 'state', 'state', 'state', 'state', 'connect:clp-sync', 'snapshot', 'shutdown']);
  assert.deepEqual(h.lease.records, { 'gmail-source': { owner: 'source' }, unrelated: { owner: 'other' } });
});

test('invalid candidates reject before opening the SDK and preserve the original validation diagnostics', async () => {
  const h = harness();
  await assert.rejects(h.operations.removeCandidate({ ...candidate, amount: 0 }, false), {
    code: 'ERR_ASSERTION', message: 'Expense amount must be negative integer cents',
  });
  assert(!h.events.some(event => event.startsWith('connect:')));
});

test('removal commit checks pending cross-currency, FX, and retired operations before SDK access', async () => {
  const h = harness({ commit: true, state: { statementFxExpenseMigrations: { migration: { status: 'pending', candidate: { sourceIds: [] } } } } });
  await assert.rejects(h.operations.removeCandidate(candidate, true), /Pending FX expense migration requires investigation/);
  assert(!h.events.some(event => event.startsWith('connect:')));
});

test('removal commit backs up, deletes, syncs, verifies readback, and releases all source ownership', async () => {
  const h = harness();
  const result = await h.operations.removeCandidate(candidate, true);
  assert.deepEqual(result, { action: 'delete', label: 'Actual/Ignore', id: 'transaction', verified: true, backup: '/synthetic/backup' });
  assert.deepEqual(h.events.slice(-10), ['backup:CLP', 'delete:transaction', 'sync', 'shutdown', 'connect:clp-sync', 'snapshot', 'json:/synthetic/backup/after.json', 'requireRun', 'save', 'shutdown']);
  assert.deepEqual(h.lease.records, { unrelated: { owner: 'other' } });
});

test('removal rejects a transaction with a preserved related record before deleting', async () => {
  const h = harness({ state: { crossAccountGmailDuplicates: { duplicate: { status: 'complete', candidate: { sourceIds: ['gmail-source'], oldTransaction: { id: 'transaction' } } } } } });
  assert.deepEqual(await h.operations.removeCandidate(candidate, false), {
    action: 'review', reason: 'Source or transaction belongs to a retired Gmail duplicate',
  });
  assert(!h.events.some(event => event.startsWith('connect:')));
});

test('removal preserves the statement-credit source reservation before SDK access', async () => {
  const h = harness({ statementReserved: true });
  assert.deepEqual(await h.operations.removeCandidate(candidate, false), {
    action: 'review', reason: 'Source or transaction belongs to statement credit',
  });
  assert.deepEqual(h.events, ['state', 'state', 'state']);
});

test('removal rejects invalid SDK readback and always shuts down the verification client', async () => {
  const h = harness({ after: { ...after, transactions: [transaction] } });
  await assert.rejects(h.operations.removeCandidate(candidate, true), /Transaction still exists after removal/);
  assert.equal(h.events.at(-1), 'shutdown');
});
