import test from 'node:test';
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { cashflow, type CashflowAction, type CashflowCandidate, type CashflowLedger, type CashflowPorts, type CashflowSnapshot, type CashflowTransaction } from './cashflow-operations.ts';

const candidate: CashflowCandidate = {
  cashflow: true, type: 'expense', currency: 'CLP', account: 'account', date: '2026-09-01', amount: -1200,
  sourceId: 'bank:cashflow-test', sourceIds: [], driveFileIds: ['statement123'], evidence: 'Verified bank statement row',
  notes: 'Purchase', category: 'expense', payeeName: 'Merchant',
};

function previewPorts(): { events: string[]; ports: CashflowPorts } {
  const events: string[] = [];
  const action: CashflowAction = { action: 'create', payeeAction: 'create' };
  const snapshot: CashflowSnapshot = { accounts: [], categories: [], payees: [], transactions: [], rules: [], schedules: [], balances: {} };
  const api = {
    async sync() {}, async shutdown() { events.push('shutdown'); },
    async createPayee() { return 'unused'; }, async addTransactions() {}, async getTransactions() { return []; },
  };
  const ports: CashflowPorts = {
    budgets: { CLP: { syncId: 'budget' } },
    async connect(syncId) { events.push(`connect:${syncId}`); return { api }; },
    async snapshot() { events.push('snapshot'); return snapshot; },
    async backup() { events.push('backup'); throw new Error('preview must not back up'); },
    async json() { events.push('json'); throw new Error('preview must not write files'); },
    async readState() { events.push('read-state'); return {}; },
    async requireRun() { events.push('require-run'); return {}; },
    async save() { events.push('save'); },
    classify() { events.push('classify'); return action; },
    notes() { throw new Error('preview must not build transaction notes'); },
    equal(actual, expected, message) { assert.deepEqual(actual, expected, message); },
    same: isDeepStrictEqual,
  };
  return { events, ports };
}

test('cashflow preview uses the native application boundary and avoids writes', async () => {
  const { events, ports } = previewPorts();
  assert.deepEqual(await cashflow(candidate, false, ports), { action: 'create', payeeAction: 'create', candidate });
  assert.deepEqual(events, ['read-state', 'connect:budget', 'snapshot', 'classify', 'shutdown']);
});

test('cashflow commit preserves backup-before-payee-before-transaction and verified audit ordering', async () => {
  const events: string[] = [];
  const snapshot: CashflowSnapshot = {
    accounts: [{ id: 'account' }], categories: [{ id: 'expense' }], payees: [], transactions: [],
    rules: [], schedules: [], balances: { account: 0 },
  };
  const ledger: CashflowLedger = {};
  const api = {
    async sync() { events.push('sync'); },
    async shutdown() { events.push('shutdown'); },
    async createPayee({ name }: { name: string }) { events.push('payee'); snapshot.payees.push({ id: 'merchant', name }); return 'merchant'; },
    async addTransactions(account: string, rows: Array<Record<string, unknown>>) {
      events.push('transaction');
      snapshot.transactions.push({ id: 'created', account, ...rows[0] } as CashflowTransaction);
      snapshot.balances[account] += Number(rows[0].amount);
    },
    async getTransactions() { return structuredClone(snapshot.transactions); },
  };
  const ports: CashflowPorts = {
    budgets: { CLP: { syncId: 'budget' } },
    async connect() { events.push('connect'); return { api }; },
    async snapshot() { events.push('snapshot'); return structuredClone(snapshot); },
    async backup() { events.push('backup'); return '/backup'; },
    async json(path) { events.push(path.endsWith('/after.json') ? 'after' : 'before'); },
    async readState() { events.push('read-state'); return ledger; },
    async requireRun() { events.push('lease'); return ledger; },
    async save(value) { events.push('audit'); Object.assign(ledger, value); },
    equal(actual, expected, message) { assert.deepEqual(actual, expected, message); },
    same: isDeepStrictEqual,
    notes(value) { return value.notes; },
    classify(_value, state) {
      events.push('classify');
      return state.transactions.length ? { action: 'existing', id: 'created' } : { action: 'create', payeeAction: 'create' };
    },
  };
  const result = await cashflow(candidate, true, ports);
  assert.equal(result.verified, true);
  assert.equal(result.id, 'created');
  assert.deepEqual(events.filter(event => ['backup', 'payee', 'transaction', 'after', 'audit'].includes(event)),
    ['backup', 'payee', 'transaction', 'after', 'audit']);
  assert.equal(ledger.cashflows?.[candidate.sourceId].status, 'registered');
});
