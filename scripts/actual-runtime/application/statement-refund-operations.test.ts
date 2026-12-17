import test from 'node:test';
import assert from 'node:assert/strict';
import { registerStatementRefund, type StatementRefundPorts } from './statement-refund-operations.ts';
import { classifyStatementRefund, type StatementRefundCandidate, type StatementRefundLedger, type StatementRefundSnapshot } from '../domain/statement-refund-policy.ts';

function fixture() {
  const original = { id: 'purchase', account: 'card', date: '2024-11-01', amount: -140000, payee: 'whoosh', category: 'transport', imported_id: 'bank:purchase', notes: 'Whoosh', is_parent: false, is_child: false, transfer_id: null, reconciled: false, schedule: null };
  const originalRecord = { type: 'expense', id: 'purchase', currency: 'CLP', account: 'card', date: original.date, amount: original.amount, category: 'transport', status: 'registered', verifiedAt: 'verified' };
  const candidate: StatementRefundCandidate = { statementRefund: true, currency: 'CLP', original, originalRecord, refundDate: '2024-11-02', refundAmount: 40000, refundSource: 'bank:refund', statementId: 'statement123', evidence: 'Statement shows the original charge and the subsequent partial refund.' };
  const snapshot: StatementRefundSnapshot = { accounts: [{ id: 'card', closed: false, offbudget: false }], categories: [{ id: 'transport', hidden: false, is_income: false }], payees: [{ id: 'whoosh', name: 'Whoosh' }], transactions: [original], balances: { card: -140000 }, rules: [], schedules: [] };
  const ledger: StatementRefundLedger = { cashflows: { 'bank:purchase': originalRecord } };
  return { candidate, snapshot, ledger };
}

function ports(events: string[], live: StatementRefundSnapshot, ledger: StatementRefundLedger): StatementRefundPorts {
  const api = {
    async sync() { events.push('sync'); },
    async shutdown() { events.push('shutdown'); },
    async addTransactions(account: string, rows: Array<Record<string, unknown>>) {
      events.push('transaction');
      live.transactions.push({ id: 'refund', account, ...rows[0], is_parent: false, is_child: false, transfer_id: null, reconciled: false, schedule: null } as StatementRefundSnapshot['transactions'][number]);
      live.balances[account] += Number(rows[0].amount);
    },
  };
  return {
    budgets: { CLP: { syncId: 'budget' } },
    async connect(syncId) { events.push(`connect:${syncId}`); return { api }; },
    async snapshot() { events.push('snapshot'); return structuredClone(live); },
    async backup() { events.push('backup'); return '/backup'; },
    async json(path) { events.push(path.endsWith('/after.json') ? 'after' : 'before'); },
    async readState() { events.push('read-state'); return ledger; },
    async requireRun() { events.push('lease'); return ledger; },
    async save(value) { events.push(`audit:${value.statementRefunds?.['bank:refund']?.status}`); Object.assign(ledger, value); },
    classify: (candidate, snapshot, state) => classifyStatementRefund(candidate, snapshot, state, { CLP: { syncId: 'budget' } }),
  };
}

test('native statement-refund preview is read-only and preserves the result contract', async () => {
  const { candidate, snapshot, ledger } = fixture();
  const events: string[] = [];
  const result = await registerStatementRefund(candidate, false, ports(events, snapshot, ledger));
  assert.deepEqual(result, { action: 'create', amount: 40000, date: '2024-11-02', account: 'card', category: 'transport', originalId: 'purchase', notes: 'Statement shows the original charge and the subsequent partial refund.\nhttps://drive.google.com/file/d/statement123/view\nsource=bank:refund\nrefundOf=purchase', candidate });
  assert.deepEqual(events, ['read-state', 'connect:budget', 'snapshot', 'shutdown']);
  assert.deepEqual(ledger, { cashflows: { 'bank:purchase': candidate.originalRecord } });
});

test('native statement-refund commit keeps backup, intent, write, readback, and registration order', async () => {
  const { candidate, snapshot, ledger } = fixture();
  const events: string[] = [];
  const result = await registerStatementRefund(candidate, true, ports(events, snapshot, ledger));
  assert.deepEqual(result, { action: 'create', amount: 40000, date: '2024-11-02', account: 'card', category: 'transport', originalId: 'purchase', notes: 'Statement shows the original charge and the subsequent partial refund.\nhttps://drive.google.com/file/d/statement123/view\nsource=bank:refund\nrefundOf=purchase', id: 'refund', verified: true, backup: '/backup' });
  assert.deepEqual(events, [
    'lease', 'connect:budget', 'snapshot', 'backup', 'before', 'sync', 'snapshot', 'lease', 'audit:pending', 'lease',
    'transaction', 'sync', 'shutdown', 'connect:budget', 'snapshot', 'after', 'lease', 'audit:registered', 'shutdown',
  ]);
  assert.equal(ledger.statementRefunds?.['bank:refund']?.status, 'registered');
  assert.deepEqual(snapshot.transactions[0], candidate.original);
});
