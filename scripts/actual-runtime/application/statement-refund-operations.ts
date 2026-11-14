import assert from 'node:assert/strict';
import {
  equalStatementRefundValues,
  statementRefundNotes,
  verifyStatementRefundCredit,
  type StatementRefundAction,
  type StatementRefundBudgets,
  type StatementRefundCandidate,
  type StatementRefundLedger,
  type StatementRefundSnapshot,
} from '../domain/statement-refund-policy.ts';

export interface StatementRefundApi {
  shutdown(): Promise<void>;
  sync(): Promise<void>;
  addTransactions(account: string, entries: Array<Record<string, unknown>>, options: { runTransfers: false; learnCategories: false }): Promise<void>;
}

export interface StatementRefundPorts {
  budgets: StatementRefundBudgets;
  connect(syncId: string): Promise<{ api: StatementRefundApi }>;
  snapshot(api: StatementRefundApi): Promise<StatementRefundSnapshot>;
  backup(api: StatementRefundApi, currency: string, before: StatementRefundSnapshot): Promise<string>;
  json(path: string, value: unknown): Promise<void>;
  readState(): Promise<StatementRefundLedger>;
  requireRun(): Promise<StatementRefundLedger>;
  save(ledger: StatementRefundLedger): Promise<void>;
  classify(candidate: StatementRefundCandidate, snapshot: StatementRefundSnapshot, ledger: StatementRefundLedger): StatementRefundAction;
}

export async function registerStatementRefund(p: StatementRefundCandidate, commit: boolean, d: StatementRefundPorts): Promise<Record<string, unknown>> {
  const BUDGETS = d.budgets;
  let l = commit ? await d.requireRun() : await d.readState(); let { api } = await d.connect(BUDGETS[p.currency].syncId), before!: StatementRefundSnapshot, action!: StatementRefundAction, dir!: string;
  try {
    before = await d.snapshot(api); action = d.classify(p, before, l); if (!commit) return { ...action, candidate: p }; if (action.action === 'existing') return { ...action, verified: true, backup: l.statementRefunds![p.refundSource].backup };
    dir = await d.backup(api, p.currency, before); await d.json(dir + '/statement-refund.json', { candidate: p }); await api.sync(); equalStatementRefundValues(await d.snapshot(api), before, 'Budget changed before refund'); l = await d.requireRun(); equalStatementRefundValues(d.classify(p, before, l), action, 'Refund preview changed');
    l.statementRefunds ??= {}; l.statementRefunds[p.refundSource] = { status: 'pending', candidate: p, backup: dir }; await d.save(l); await d.requireRun();
    await api.addTransactions(p.original.account, [{ date: p.refundDate, amount: p.refundAmount, payee: p.original.payee, category: p.original.category, imported_id: p.refundSource, notes: statementRefundNotes(p), cleared: false }], { runTransfers: false, learnCategories: false }); await api.sync();
  } finally { await api.shutdown(); }
  ({ api } = await d.connect(BUDGETS[p.currency].syncId));
  try {
    const after = await d.snapshot(api), matches = after.transactions.filter(x => x.imported_id === p.refundSource); assert.equal(matches.length, 1, 'Refund missing or duplicated'); verifyStatementRefundCredit(p, matches[0]);
    for (const key of ['accounts', 'categories', 'payees', 'rules', 'schedules']) equalStatementRefundValues(after[key], before[key], 'Unrelated ' + key + ' changed');
    assert.equal(after.transactions.length, before.transactions.length + 1, 'Unexpected transaction count'); const byId = new Map(after.transactions.map(x => [x.id, x])); assert.equal(byId.size, after.transactions.length); for (const t of before.transactions) equalStatementRefundValues(byId.get(t.id), t, 'Existing transaction changed');
    equalStatementRefundValues(Object.keys(after.balances).sort(), Object.keys(before.balances).sort(), 'Accounts changed'); for (const [id, b] of Object.entries(before.balances)) assert.equal(after.balances[id], b + (id === p.original.account ? p.refundAmount : 0), 'Unexpected balance');
    await d.json(dir + '/after.json', after); l = await d.requireRun(); equalStatementRefundValues(l.statementRefunds?.[p.refundSource], { status: 'pending', candidate: p, backup: dir }, 'Refund intent changed'); equalStatementRefundValues(l.cashflows?.[p.original.imported_id!], p.originalRecord, 'Original ledger changed'); l.statementRefunds![p.refundSource] = { status: 'registered', candidate: p, backup: dir, id: matches[0].id, verifiedAt: new Date().toISOString() }; await d.save(l); return { ...action, id: matches[0].id, verified: true, backup: dir };
  } finally { await api.shutdown(); }
}

