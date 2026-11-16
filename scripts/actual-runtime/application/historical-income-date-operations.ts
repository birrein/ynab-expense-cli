import assert from 'node:assert/strict';
import { BUDGETS } from '../../actual-daily-policy.mjs';
import { classifyIncomeDate } from '../domain/historical-income-date-policy.ts';

type Candidate = Parameters<typeof classifyIncomeDate>[0] & { currency: keyof typeof BUDGETS };
type Snapshot = Parameters<typeof classifyIncomeDate>[1];
type Ledger = Parameters<typeof classifyIncomeDate>[2];
type Transaction = Snapshot['transactions'][number];
type Classification = ReturnType<typeof classifyIncomeDate>;

export interface HistoricalIncomeDateApi {
  sync(): Promise<void>;
  shutdown(): Promise<void>;
  updateTransaction(id: string, changes: { date: string }): Promise<void>;
}

export interface HistoricalIncomeDateDependencies {
  connect(syncId: string): Promise<{ api: HistoricalIncomeDateApi }>;
  snapshot(api: HistoricalIncomeDateApi): Promise<Snapshot>;
  backup(api: HistoricalIncomeDateApi, currency: string, before: Snapshot): Promise<string>;
  requireRun(): Promise<Ledger>;
  readState(): Promise<Ledger>;
  save(ledger: Ledger): Promise<void>;
  json(path: string, value: unknown): Promise<void>;
  expectedPlan: string | undefined;
  readDashboard?: (api: HistoricalIncomeDateApi) => Promise<unknown>;
}

const canon = (v: unknown): unknown => Array.isArray(v)
  ? v.map(canon)
  : v && typeof v === 'object'
    ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canon((v as Record<string, unknown>)[k])]))
    : v;
const eq = (a: unknown, b: unknown, m?: string): void => assert.deepEqual(canon(a), canon(b), m);
const auditKey = (c: Candidate): 'expenseStatementDateCorrections' | 'incomeStatementDateCorrections' =>
  Object.hasOwn(c, 'historicalExpenseStatementDate') ? 'expenseStatementDateCorrections' : 'incomeStatementDateCorrections';

function verifyAfter(c: Candidate, before: Snapshot, after: Snapshot): void {
  const expected = { ...before, transactions: before.transactions.map(t => t.id === c.oldTransaction.id ? { ...t, date: c.newDate } : t) };
  const { transactions: at, ...ar } = after, { transactions: bt, ...br } = expected;
  eq(ar, br, 'Unrelated state or final balances changed');
  assert.equal(at.length, bt.length);
  const byId = new Map(at.map(t => [t.id, t]));
  assert.equal(byId.size, at.length);
  for (const t of bt) eq(byId.get(t.id), t, 'Transaction differs');
  for (let day = Math.min(Date.parse(c.oldTransaction.date), Date.parse(c.newDate)); day <= Math.max(Date.parse(c.oldTransaction.date), Date.parse(c.newDate)); day += 86400000) {
    const date = new Date(day).toISOString().slice(0, 10), sum = (tx: Transaction[]) => tx.filter(t => t.account === c.oldTransaction.account && !t.is_child && t.date <= date).reduce((n, t) => n + t.amount, 0);
    assert.equal(sum(at), sum(bt), 'Daily balance differs');
  }
}

export async function correctIncomeDate(c: Candidate, commit: boolean, d: HistoricalIncomeDateDependencies) {
  const key = auditKey(c);
  let l = commit ? await d.requireRun() : await d.readState(), prior = l[key]?.[c.oldTransaction?.id];
  if (prior) {
    assert.equal(prior.status, 'complete', 'Pending correction requires investigation');
    assert.equal(prior.planHash, d.expectedPlan, 'Plan hash differs');
    const { api } = await d.connect(BUDGETS[c.currency].syncId);
    try {
      classifyIncomeDate(c, await d.snapshot(api), l);
      return { action: 'existing', verified: true, backup: prior.backup };
    } finally { await api.shutdown(); }
  }
  let api: HistoricalIncomeDateApi, before: Snapshot, plan: Classification & { planHash?: string }, dir: string;
  ({ api } = await d.connect(BUDGETS[c.currency].syncId));
  try {
    before = await d.snapshot(api);
    if (d.readDashboard) before.dashboards = await d.readDashboard(api);
    plan = classifyIncomeDate(c, before, l);
    if (!commit) return { ...plan, candidate: c };
    assert.equal(plan.planHash, d.expectedPlan, 'Plan digest changed');
    dir = await d.backup(api, c.currency, before);
    await d.json(dir + '/' + (key === 'expenseStatementDateCorrections' ? 'expense' : 'income') + '-statement-date.json', { candidate: c, plan });
    await api.sync();
    const current = await d.snapshot(api);
    if (d.readDashboard) current.dashboards = await d.readDashboard(api);
    eq(current, before, 'Budget changed before write');
    l = await d.requireRun();
    const refreshed: Classification & { planHash?: string } = classifyIncomeDate(c, current, l);
    assert.equal(refreshed.planHash, d.expectedPlan, 'Plan digest changed');
    l[key] ??= {};
    l[key][c.oldTransaction.id] = { status: 'pending', candidate: c, planHash: plan.planHash, backup: dir };
    await d.save(l);
    await d.requireRun();
    await api.updateTransaction(c.oldTransaction.id, { date: c.newDate });
    let observed = false;
    for (let i = 0; i < 50; i++) {
      const x = await d.snapshot(api);
      if (x.transactions.find(t => t.id === c.oldTransaction.id)?.date === c.newDate) { observed = true; break; }
      await new Promise(r => setTimeout(r, 100));
    }
    assert(observed, 'Update incomplete; inspect pending audit');
    await api.sync();
  } finally { await api.shutdown(); }
  ({ api } = await d.connect(BUDGETS[c.currency].syncId));
  try {
    const after = await d.snapshot(api);
    if (d.readDashboard) after.dashboards = await d.readDashboard(api);
    verifyAfter(c, before, after);
    await d.json(dir + '/after.json', after);
    l = await d.requireRun();
    const a = l[key]?.[c.oldTransaction.id];
    assert.equal(a?.status, 'pending');
    eq(a.candidate, c, 'Pending audit changed');
    a.status = 'complete';
    a.verifiedAt = new Date().toISOString();
    await d.save(l);
    return { action: 'correct', id: c.oldTransaction.id, verified: true, backup: dir };
  } finally { await api.shutdown(); }
}
