import assert from 'node:assert/strict';
import test from 'node:test';
import { BUDGETS } from '../domain/daily-policy.ts';
import { createDailyExpenseOperations, type DailyExpenseDependencies } from './daily-expense-operations.ts';

type Snapshot = Awaited<ReturnType<DailyExpenseDependencies['snapshot']>>;
const candidate = {
  currency: 'CLP', account: 'account', date: '2025-01-02', amount: -125, sourceId: 'gmail-source', sourceIds: ['gmail-source'],
  payeeName: 'Payee', category: 'category', notes: 'Lunch #food', evidence: 'synthetic evidence',
};
const transaction = {
  id: 'transaction', account: 'account', date: '2025-01-02', amount: -125, payee: 'payee', category: 'category',
  imported_id: 'gmail:gmail-source', cleared: false, notes: '#food\nLunch\nhttps://mail.google.com/mail/u/0/#all/gmail-source',
};
const before = {
  accounts: [{ id: 'account', closed: false, offbudget: false }], categories: [{ id: 'category', hidden: false }],
  payees: [{ id: 'payee', name: 'Payee' }], rules: [], schedules: [], transactions: [], balances: { account: 1000 },
} as unknown as Snapshot;

function harness(options: { wrongReadback?: boolean } = {}) {
  const events: string[] = [];
  const ledger = { activeRun: { id: 'run' }, records: { unrelated: { owner: 'other' } } };
  let after: Snapshot = { ...before, transactions: [], balances: { account: 1000 } };
  let snapshots = 0;
  const api = {
    shutdown: async () => { events.push('shutdown'); },
    sync: async () => { events.push('sync'); },
    createPayee: async () => { events.push('createPayee'); return 'payee'; },
    addTransactions: async (account: string, entries: Record<string, unknown>[]) => {
      events.push('addTransactions');
      const inserted = { ...entries[0], id: 'transaction', account };
      after = { ...before, transactions: [inserted], balances: { account: 875 } } as unknown as Snapshot;
    },
    getTransactions: async () => { events.push('getTransactions'); return [transaction]; },
    updateTransaction: async () => { events.push('updateTransaction'); },
  };
  const dependencies: DailyExpenseDependencies = {
    BUDGETS,
    connect: async syncId => { events.push(`connect:${syncId}`); return { api }; },
    snapshot: async () => { events.push('snapshot'); snapshots += 1; if (snapshots > 1 && options.wrongReadback) return { ...after, transactions: [] }; return snapshots === 1 ? before : after; },
    backup: async (_api, currency, value) => { events.push(`backup:${currency}`); assert.equal(value, before); return '/synthetic/backup'; },
    json: async path => { events.push(`json:${path}`); },
    requireRun: async () => { events.push('requireRun'); return ledger; },
    save: async () => { events.push('save'); },
    equal: (actual, expected) => assert.deepEqual(actual, expected),
  };
  return { operations: createDailyExpenseOperations(dependencies), events, ledger };
}

test('expense plan validates and injects its notes without lease or write effects', async () => {
  const h = harness();
  const result = await h.operations.expenseFinancial(candidate, false);
  assert.equal(result.action, 'create');
  assert.equal(result.newNotes, '#food\nLunch\nhttps://mail.google.com/mail/u/0/#all/gmail-source');
  assert.deepEqual(h.events, [`connect:${BUDGETS.CLP.syncId}`, 'snapshot', 'shutdown']);
  assert.deepEqual(h.ledger.records, { unrelated: { owner: 'other' } });
});

test('original invalid candidate rejects before lease, SDK access, or ledger mutation', async () => {
  const h = harness();
  await assert.rejects(h.operations.expenseFinancial({ ...candidate, amount: 0 }, true), {
    code: 'ERR_ASSERTION', message: 'Expense must be negative; explicit refund must be positive integer cents',
  });
  assert.deepEqual(h.events, []);
  assert.deepEqual(h.ledger.records, { unrelated: { owner: 'other' } });
});

test('expense commit creates, syncs, verifies fresh readback, then records source ownership', async () => {
  const h = harness();
  const result = await h.operations.expenseFinancial(candidate, true);
  assert.equal(result.verified, true);
  assert.equal(result.id, 'transaction');
  assert.deepEqual(h.events, [
    'requireRun', `connect:${BUDGETS.CLP.syncId}`, 'snapshot', 'backup:CLP', 'addTransactions', 'getTransactions', 'sync', 'shutdown',
    `connect:${BUDGETS.CLP.syncId}`, 'snapshot', 'json:/synthetic/backup/after.json', 'requireRun', 'save', 'shutdown',
  ]);
  assert.deepEqual(Object.keys(h.ledger.records), ['unrelated', 'gmail-source']);
});

test('failed post-write readback does not save ledger ownership and shuts down verification client', async () => {
  const h = harness({ wrongReadback: true });
  await assert.rejects(h.operations.expenseFinancial(candidate, true), /Transaction missing after download/);
  assert.equal(h.events.filter(event => event === 'requireRun').length, 1);
  assert(!h.events.includes('save'));
  assert.equal(h.events.at(-1), 'shutdown');
  assert.deepEqual(h.ledger.records, { unrelated: { owner: 'other' } });
});

test('split plan preserves child notes and verifies transaction notes on write', async () => {
  const split = { ...candidate, category: undefined, categoryReason: undefined, amount: -300, sourceId: 'split-source', sourceIds: ['split-source'], splits: [
    { amount: -100, category: 'category', notes: 'Coffee #food' }, { amount: -200, category: 'category', notes: 'Meal' },
  ] };
  const h = harness();
  const plan = await h.operations.expenseFinancial(split, false);
  assert.deepEqual(plan.splitNotes, ['#food\nCoffee', 'Meal']);
  assert(!h.events.some(event => event === 'addTransactions' || event === 'save'));
});
