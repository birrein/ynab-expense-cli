import assert from 'node:assert/strict';
import {
  crossAccountStatementRefundPlanHash,
  equalCrossAccountStatementRefundValues,
  merchantRecord,
  notes,
  verifyCrossAccountStatementRefundCredit,
  type CrossAccountStatementRefundAction,
  type CrossAccountStatementRefundCandidate,
  type CrossAccountStatementRefundLedger,
  type CrossAccountStatementRefundSnapshot,
} from '../domain/cross-account-statement-refund-policy.ts';

export interface CrossAccountStatementRefundApi {
  shutdown(): Promise<void>;
  sync(): Promise<void>;
  addTransactions(account: string, entries: Array<Record<string, unknown>>, options: { runTransfers: false; learnCategories: false }): Promise<void>;
}

export interface CrossAccountStatementRefundPorts {
  expectedPlan?: string | null;
  connect(syncId: string): Promise<{ api: CrossAccountStatementRefundApi }>;
  snapshot(api: CrossAccountStatementRefundApi): Promise<CrossAccountStatementRefundSnapshot>;
  backup(api: CrossAccountStatementRefundApi, currency: string, before: CrossAccountStatementRefundSnapshot): Promise<string>;
  json(path: string, value: unknown): Promise<void>;
  readState(): Promise<CrossAccountStatementRefundLedger>;
  requireRun(): Promise<CrossAccountStatementRefundLedger>;
  save(ledger: CrossAccountStatementRefundLedger): Promise<void>;
  budgetSyncId(currency: string): string;
  classify(candidate: CrossAccountStatementRefundCandidate, snapshot: CrossAccountStatementRefundSnapshot,
    ledger: CrossAccountStatementRefundLedger): CrossAccountStatementRefundAction;
}

export async function registerCrossAccountStatementRefund(
  p: CrossAccountStatementRefundCandidate,
  commit: boolean,
  d: CrossAccountStatementRefundPorts,
): Promise<Record<string, unknown>> {
  let l = commit ? await d.requireRun() : await d.readState();
  let { api } = await d.connect(d.budgetSyncId(p.currency));
  let before!: CrossAccountStatementRefundSnapshot, action!: CrossAccountStatementRefundAction, dir!: string;
  try {
    before = await d.snapshot(api); action = d.classify(p, before, l);
    if (!commit) return { ...action, candidate: p, planHash: crossAccountStatementRefundPlanHash(p, before, action) };
    if (action.action === 'existing') return { ...action, verified: true, backup: l.crossAccountStatementRefunds![p.refundSource].backup };
    assert(typeof d.expectedPlan === 'string' && d.expectedPlan === crossAccountStatementRefundPlanHash(p, before, action),
      'Preview hash missing or budget/candidate changed; rerun plan');
    dir = await d.backup(api, p.currency, before);
    await d.json(dir + '/cross-account-statement-refund.json', { candidate: p });
    await api.sync(); equalCrossAccountStatementRefundValues(await d.snapshot(api), before, 'Budget changed before refund');
    l = await d.requireRun();
    equalCrossAccountStatementRefundValues(d.classify(p, before, l), action, 'Refund preview changed');
    l.crossAccountStatementRefunds ??= {};
    l.crossAccountStatementRefunds[p.refundSource] = { status: 'pending', candidate: p, backup: dir };
    await d.save(l); await d.requireRun();
    await api.addTransactions(p.destinationAccount, [{ date: p.refundDate, amount: p.refundAmount,
      payee: p.original.payee, category: p.original.category, imported_id: p.refundSource,
      notes: notes(p), cleared: false }], { runTransfers: false, learnCategories: false });
    await api.sync();
  } finally { await api.shutdown(); }
  ({ api } = await d.connect(d.budgetSyncId(p.currency)));
  try {
    const after = await d.snapshot(api), matches = after.transactions.filter(x => x.imported_id === p.refundSource);
    assert.equal(matches.length, 1, 'Refund missing or duplicated');
    verifyCrossAccountStatementRefundCredit(p, matches[0]);
    for (const key of ['accounts', 'categories', 'payees', 'rules', 'schedules']) {
      equalCrossAccountStatementRefundValues(after[key], before[key], 'Unrelated ' + key + ' changed');
    }
    assert.equal(after.transactions.length, before.transactions.length + 1, 'Unexpected transaction count');
    const byId = new Map(after.transactions.map(x => [x.id, x])); assert.equal(byId.size, after.transactions.length);
    for (const t of before.transactions) equalCrossAccountStatementRefundValues(byId.get(t.id), t, 'Existing transaction changed');
    equalCrossAccountStatementRefundValues(Object.keys(after.balances).sort(), Object.keys(before.balances).sort(), 'Accounts changed');
    for (const [id, b] of Object.entries(before.balances)) {
      assert.equal(after.balances[id], b + (id === p.destinationAccount ? p.refundAmount : 0), 'Unexpected balance');
    }
    await d.json(dir + '/after.json', after); l = await d.requireRun();
    equalCrossAccountStatementRefundValues(l.crossAccountStatementRefunds?.[p.refundSource],
      { status: 'pending', candidate: p, backup: dir }, 'Refund intent changed');
    equalCrossAccountStatementRefundValues(l.records?.[p.purchaseSourceId], p.originalRecord, 'Original ledger changed');
    assert(!l.records?.[p.merchantMessageId], 'Refund merchant ledger changed');
    const verifiedAt = new Date().toISOString();
    l.records![p.merchantMessageId] = merchantRecord(p, matches[0].id, verifiedAt, dir);
    l.crossAccountStatementRefunds![p.refundSource] = { status: p.pendingCategoryReason ? 'registered-pending-category' : 'registered',
      candidate: p, backup: dir, id: matches[0].id, verifiedAt };
    await d.save(l); return { ...action, id: matches[0].id, verified: true, backup: dir };
  } finally { await api.shutdown(); }
}

