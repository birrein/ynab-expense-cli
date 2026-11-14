import test from 'node:test';
import assert from 'node:assert/strict';
import { merchantRecord, notes, type CrossAccountStatementRefundCandidate } from '../domain/cross-account-statement-refund-policy.ts';
import { classifyLinkedRefundCategory, pendingRefundPairConflict, type LinkedRefundCategoryCandidate, type LinkedRefundCategoryLedger, type LinkedRefundCategoryLedgerRecord, type LinkedRefundCategorySnapshot } from '../domain/linked-refund-category-policy.ts';
import { resolveLinkedRefundCategory } from './linked-refund-category-operations.ts';
import { createLinkedRefundCategoryAdapter } from '../adapters/linked-refund-category-adapter.ts';

function fixture() {
  const purchase = { id: 'purchase', account: 'card', date: '2024-08-27', amount: -1239000, payee: 'merchant', category: null, imported_id: 'gmail:abcd111111111111', notes: 'Purchase', is_parent: false, is_child: false, transfer_id: null, reconciled: false, schedule: null };
  const refund = { id: 'refund', account: 'wallet', date: '2024-09-07', amount: 1239000, payee: 'merchant', category: null, imported_id: 'bank:wallet:refund:123', notes: '', is_parent: false, is_child: false, transfer_id: null, reconciled: false, schedule: null };
  const purchaseRecord = { transactionId: 'purchase', currency: 'CLP', account: 'card', date: purchase.date, amount: purchase.amount, payee: 'Merchant', category: null, sourceIds: ['abcd111111111111'], status: 'pending-category', reason: 'Unknown', verifiedAt: 'purchase-verified', backup: '/backup1' };
  const refundAudit = { status: 'registered-pending-category', id: 'refund', verifiedAt: 'refund-verified', backup: '/backup2', candidate: { currency: 'CLP', original: purchase, originalRecord: purchaseRecord, purchaseSourceId: 'abcd111111111111', destinationAccount: 'wallet', refundDate: refund.date, refundAmount: refund.amount, refundSource: refund.imported_id, merchantMessageId: 'dcba222222222222', pendingCategoryReason: 'Purchase remains unresolved', statementId: 'statement123', paymentReference: 'payment123', evidence: 'Merchant and statement identify the same refund.' } };
  refund.notes = notes(refundAudit.candidate as unknown as CrossAccountStatementRefundCandidate);
  const refundRecord = merchantRecord(refundAudit.candidate as unknown as CrossAccountStatementRefundCandidate, refund.id, refundAudit.verifiedAt, refundAudit.backup) as LinkedRefundCategoryLedgerRecord;
  const candidate: LinkedRefundCategoryCandidate = { linkedRefundCategoryResolution: true, currency: 'CLP', refundSource: refund.imported_id, purchase, refund, purchaseRecord, refundRecord, refundAudit, category: 'personal', evidence: 'User confirmed the category of the purchase and its linked refund.' };
  const snapshot: LinkedRefundCategorySnapshot = { accounts: [{ id: 'card', closed: false, offbudget: false }, { id: 'wallet', closed: false, offbudget: false }], categories: [{ id: 'personal', hidden: false, is_income: false }], payees: [{ id: 'merchant', name: 'Merchant' }], transactions: [structuredClone(purchase), structuredClone(refund)], balances: { card: -1239000, wallet: 1239000 }, rules: [], schedules: [] };
  const ledger: LinkedRefundCategoryLedger = { records: { abcd111111111111: structuredClone(purchaseRecord), dcba222222222222: structuredClone(candidate.refundRecord) }, crossAccountStatementRefunds: { [candidate.refundSource]: structuredClone(refundAudit) } };
  return { candidate, snapshot, ledger };
}

test('native policy previews the exact linked purchase/refund category change and blocks reserved pairs', () => {
  const { candidate, snapshot, ledger } = fixture();
  assert.deepEqual(classifyLinkedRefundCategory(candidate, snapshot, ledger, { CLP: { syncId: 'budget' } }), {
    action: 'resolve', purchaseId: 'purchase', refundId: 'refund', category: 'personal',
    newRefundNotes: 'Merchant and statement identify the same refund.\nhttps://mail.google.com/mail/u/0/#all/dcba222222222222\nhttps://drive.google.com/file/d/statement123/view\npaymentReference=payment123\nsource=bank:wallet:refund:123\nrefundOf=purchase',
  });
  assert.throws(() => classifyLinkedRefundCategory(candidate, snapshot, ledger, {}));
  assert.throws(() => classifyLinkedRefundCategory({ ...candidate, evidence: '' }, snapshot, ledger, { CLP: { syncId: 'budget' } }), /evidence/i);
  assert.equal(pendingRefundPairConflict({ sourceId: 'abcd111111111111' }, ledger), true);
  assert.equal(pendingRefundPairConflict({ transactionId: 'unrelated' }, ledger), false);
});

test('native application writes durable intent before ordered paired updates and completes ledger after readback', async () => {
  const { candidate, snapshot, ledger } = fixture();
  const live = structuredClone(snapshot);
  const events: string[] = [];
  const api = {
    async sync() { events.push('sync'); },
    async shutdown() { events.push('shutdown'); },
    async updateTransaction(id: string, patch: Record<string, unknown>) {
      events.push(`update:${id}`);
      assert.equal(ledger.linkedRefundCategoryResolutions?.[candidate.refundSource]?.status, 'pending');
      const transaction = live.transactions.find(item => item.id === id);
      assert(transaction);
      Object.assign(transaction, patch);
    },
  };
  const ports = createLinkedRefundCategoryAdapter({
    budgets: { CLP: { syncId: 'budget' } }, expectedPlan: null,
    async connect(syncId) { events.push(`connect:${syncId}`); return { api }; },
    async snapshot() { events.push('snapshot'); return structuredClone(live); },
    async backup() { events.push('backup'); return '/backup3'; },
    async json(path) { events.push(path.endsWith('/after.json') ? 'after' : 'intent-file'); },
    async readState() { events.push('read-state'); return ledger; },
    async requireRun() { events.push('lease'); return ledger; },
    async save(value) { events.push(`audit:${value.linkedRefundCategoryResolutions?.[candidate.refundSource]?.status}`); Object.assign(ledger, value); },
    now: () => '2024-10-01T00:00:00.000Z',
  });
  const preview = await resolveLinkedRefundCategory(candidate, false, ports);
  assert.equal(preview.action, 'resolve');
  ports.expectedPlan = String(preview.planHash);
  events.length = 0;
  const result = await resolveLinkedRefundCategory(candidate, true, ports);
  assert.equal(result.verified, true);
  assert.deepEqual(events, ['lease', 'connect:budget', 'snapshot', 'backup', 'intent-file', 'sync', 'snapshot', 'lease', 'audit:pending', 'lease', 'update:purchase', 'update:refund', 'sync', 'shutdown', 'connect:budget', 'snapshot', 'after', 'lease', 'audit:complete', 'shutdown']);
  assert.deepEqual(live.balances, snapshot.balances);
  assert.equal(ledger.linkedRefundCategoryResolutions?.[candidate.refundSource]?.status, 'complete');
  assert.equal(ledger.records?.abcd111111111111?.category, 'personal');
  assert.equal(ledger.records?.dcba222222222222?.category, 'personal');
});

test('native application leaves pending intent after interrupted write and refuses retry', async () => {
  const { candidate, snapshot, ledger } = fixture();
  const events: string[] = [];
  let writes = 0;
  const api = {
    async sync() {}, async shutdown() {},
    async updateTransaction() { writes++; throw new Error('interrupted'); },
  };
  const ports = createLinkedRefundCategoryAdapter({
    budgets: { CLP: { syncId: 'budget' } }, expectedPlan: null,
    async connect() { return { api }; }, async snapshot() { return structuredClone(snapshot); },
    async backup() { return '/backup'; }, async json() {}, async readState() { return ledger; },
    async requireRun() { return ledger; }, async save(value) { Object.assign(ledger, value); }, now: () => 'now',
  });
  ports.expectedPlan = String((await resolveLinkedRefundCategory(candidate, false, ports)).planHash);
  await assert.rejects(resolveLinkedRefundCategory(candidate, true, ports), /interrupted/);
  assert.equal(ledger.linkedRefundCategoryResolutions?.[candidate.refundSource]?.status, 'pending');
  await assert.rejects(resolveLinkedRefundCategory(candidate, true, ports), /Pending resolution requires investigation/);
  assert.equal(writes, 1);
});
