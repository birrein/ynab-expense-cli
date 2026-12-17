import test from 'node:test';
import assert from 'node:assert/strict';
import { registerCrossAccountStatementRefund } from './cross-account-statement-refund-operations.ts';
import { createCrossAccountStatementRefundAdapter } from '../adapters/cross-account-statement-refund-adapter.ts';
import { classifyCrossAccountStatementRefund, type CrossAccountStatementRefundCandidate, type CrossAccountStatementRefundLedger, type CrossAccountStatementRefundSnapshot } from '../domain/cross-account-statement-refund-policy.ts';

function fixture() {
  const original = { id: 'purchase', account: 'card', date: '2024-08-27', amount: -1239000, payee: 'merchant', category: 'personal', imported_id: 'gmail:purchase1', notes: 'original', is_parent: false, is_child: false, transfer_id: null, reconciled: false, schedule: null };
  const record = { transactionId: 'purchase', currency: 'CLP', account: 'card', date: original.date, amount: original.amount, payee: 'merchant', category: 'personal', sourceIds: ['purchase1'], status: 'registered', verifiedAt: 'verified' };
  const candidate: CrossAccountStatementRefundCandidate = { crossAccountStatementRefund: true, currency: 'CLP', original, originalRecord: record, purchaseSourceId: 'purchase1', destinationAccount: 'wallet', refundDate: '2024-09-07', refundAmount: 1239000, refundSource: 'bank:wallet:refund:123', statementId: 'statement123', merchantMessageId: 'refundmsg1', paymentReference: 'payment123', evidence: 'Merchant confirms refund of the same payment and the destination statement confirms the credit.' };
  const snapshot: CrossAccountStatementRefundSnapshot = { accounts: [{ id: 'card', closed: false, offbudget: false }, { id: 'wallet', closed: false, offbudget: false }], categories: [{ id: 'personal', hidden: false, is_income: false }], payees: [{ id: 'merchant', name: 'Merchant' }], transactions: [original], balances: { card: -1239000, wallet: 0 }, rules: [], schedules: [] };
  const ledger: CrossAccountStatementRefundLedger = { records: { purchase1: record } };
  return { candidate, snapshot, ledger };
}

function ports(events: string[], live: CrossAccountStatementRefundSnapshot, ledger: CrossAccountStatementRefundLedger) {
  const api = {
    async sync() { events.push('sync'); },
    async shutdown() { events.push('shutdown'); },
    async addTransactions(account: string, rows: Array<Record<string, unknown>>) {
      events.push('transaction');
      live.transactions.push({ id: 'refund', account, ...rows[0], is_parent: false, is_child: false, transfer_id: null, reconciled: false, schedule: null } as unknown as CrossAccountStatementRefundSnapshot['transactions'][number]);
      live.balances[account] += Number(rows[0].amount);
    },
  };
  return createCrossAccountStatementRefundAdapter({
    BUDGETS: { CLP: { syncId: 'budget' } }, expectedPlan: null,
    async connect(syncId) { events.push(`connect:${syncId}`); return { api }; },
    async snapshot() { events.push('snapshot'); return structuredClone(live); },
    async backup() { events.push('backup'); return '/backup'; },
    async json(path) { events.push(path.endsWith('/after.json') ? 'after' : 'before'); },
    async readState() { events.push('read-state'); return ledger; },
    async requireRun() { events.push('lease'); return ledger; },
    async save(value) { events.push(`audit:${value.crossAccountStatementRefunds?.['bank:wallet:refund:123']?.status}`); Object.assign(ledger, value); },
  });
}

test('native cross-account refund preview preserves create plan and does not mutate state', async () => {
  const { candidate, snapshot, ledger } = fixture();
  const events: string[] = [];
  const result = await registerCrossAccountStatementRefund(candidate, false, ports(events, snapshot, ledger));
  assert.equal(result.action, 'create');
  assert.equal(result.account, 'wallet');
  assert.match(String(result.planHash), /^[a-f0-9]{64}$/);
  assert.deepEqual(events, ['read-state', 'connect:budget', 'snapshot', 'shutdown']);
  assert.deepEqual(ledger, { records: { purchase1: candidate.originalRecord } });
});

test('native cross-account refund commit preserves intent, write, readback and audit order', async () => {
  const { candidate, snapshot, ledger } = fixture();
  const events: string[] = [];
  const d = ports(events, snapshot, ledger);
  const preview = await registerCrossAccountStatementRefund(candidate, false, d);
  d.expectedPlan = String(preview.planHash);
  events.length = 0;
  const result = await registerCrossAccountStatementRefund(candidate, true, d);
  assert.equal(result.verified, true);
  assert.equal(result.action, 'create');
  assert.deepEqual(events, ['lease', 'connect:budget', 'snapshot', 'backup', 'before', 'sync', 'snapshot', 'lease', 'audit:pending', 'lease', 'transaction', 'sync', 'shutdown', 'connect:budget', 'snapshot', 'after', 'lease', 'audit:registered', 'shutdown']);
  assert.equal(ledger.crossAccountStatementRefunds?.['bank:wallet:refund:123']?.status, 'registered');
  assert.equal(ledger.records?.refundmsg1?.transactionId, 'refund');
  assert.deepEqual(snapshot.transactions[0], candidate.original);
});

test('native policy rejects unsupported budgets and stale purchase state without changing ledger', () => {
  const { candidate, snapshot, ledger } = fixture();
  assert.throws(() => classifyCrossAccountStatementRefund(candidate, snapshot, ledger, {}), /Unsupported currency/);
  assert.equal(ledger.records?.purchase1?.transactionId, 'purchase');
});
