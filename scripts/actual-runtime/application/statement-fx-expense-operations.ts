import assert from 'node:assert/strict';
import { BUDGETS } from '../../actual-daily-policy.mjs';
import {
  classifyStatementFxExpense, validateStatementFxExpense as validate,
  hasPendingFxExpenseMigration, compareStatementFxExpenseValues as eq,
  statementFxExpenseNotes as newNotes, mapStatementFxExpenseRecord as mappedRecord,
  statementFxExpenseSourceMatch as sourceMatch, statementFxExpenseTargetMatches as targetMatches,
  type StatementFxExpenseCandidate as Candidate, type StatementFxExpenseLedger as Ledger,
  type StatementFxExpenseSnapshot as Snapshot, type StatementFxExpenseSnapshots as Snapshots,
  type StatementFxExpenseDashboards as Dashboards,
} from '../domain/statement-fx-expense-policy.ts';

export type StatementFxExpenseApi = {
  sync(): Promise<unknown>; shutdown(): Promise<unknown>;
  addTransactions(account: string, rows: Array<Record<string, unknown>>, options: { runTransfers: boolean; learnCategories: boolean }): Promise<unknown>;
  deleteTransaction(id: string): Promise<unknown>;
};
export type StatementFxExpenseDependencies = {
  budgets?: typeof BUDGETS;
  expectedPlan?: string | null;
  connect(id: string): Promise<{ api: StatementFxExpenseApi }>;
  snapshot(api: StatementFxExpenseApi): Promise<Snapshot>;
  readDashboard(api: StatementFxExpenseApi): Promise<unknown[]>;
  backup(api: StatementFxExpenseApi, currency: string, snapshot: Snapshot): Promise<string>;
  json(path: string, value: unknown): Promise<unknown>;
  readState(): Promise<Ledger>; requireRun(): Promise<Ledger>; save(ledger: Ledger): Promise<unknown>;
};

async function withBudget<T>(d: StatementFxExpenseDependencies, currency: 'CLP' | 'USD', fn: (api: StatementFxExpenseApi) => Promise<T>): Promise<T> {
  const { api } = await d.connect((d.budgets ?? BUDGETS)[currency].syncId);
  try { return await fn(api); } finally { await api.shutdown(); }
}
async function snapshots(d: StatementFxExpenseDependencies): Promise<{ s: Snapshots; dashboards: Dashboards }> {
  const s = {} as Snapshots, dashboards = {} as Dashboards;
  for (const currency of ['CLP', 'USD'] as const) await withBudget(d, currency, async api => { const k = currency.toLowerCase() as 'clp' | 'usd'; s[k] = await d.snapshot(api); dashboards[k] = await d.readDashboard(api); });
  return { s, dashboards };
}
function verify(before: Snapshots, after: Snapshots, p: Candidate): string {
  const found = after.usd.transactions.filter(t => sourceMatch(t, p)); assert.equal(found.length, 1, 'New expense missing or duplicate'); const t = found[0]; assert(targetMatches(t, p), 'New expense differs'); assert(!after.clp.transactions.some(x => x.id === p.oldTransaction.id || sourceMatch(x, p)), 'Old source remains');
  for (const k of ['clp', 'usd'] as const) { const old = before[k], now = after[k]; for (const field of Object.keys(old).filter(x => !['transactions', 'balances'].includes(x))) eq(now[field], old[field], `Unrelated ${k} ${field}`); const oldList = old.transactions.filter(x => k !== 'clp' || x.id !== p.oldTransaction.id), newList = now.transactions.filter(x => k !== 'usd' || x.id !== t.id); eq(newList, oldList, `Other ${k} transactions changed`); const balances = structuredClone(old.balances); balances[k === 'clp' ? p.oldTransaction.account : p.usd.account] += k === 'clp' ? -p.oldTransaction.amount : p.usd.amount; eq(now.balances, balances, `Unexpected ${k} balance`); }
  return t.id;
}
function verifyDestination(before: Snapshot, after: Snapshot, p: Candidate): string {
  const found = after.transactions.filter(t => sourceMatch(t, p)); assert.equal(found.length, 1, 'New destination missing or duplicate'); const t = found[0]; assert(targetMatches(t, p), 'New destination differs'); eq(after.transactions.filter(x => x.id !== t.id), before.transactions, 'Other destination transactions changed');
  for (const field of Object.keys(before).filter(x => !['transactions', 'balances'].includes(x))) eq(after[field], before[field], `Unrelated destination ${field} changed`);
  const balances = structuredClone(before.balances); balances[p.usd.account] += p.usd.amount; eq(after.balances, balances, 'Destination balance differs'); return t.id;
}

type Decision = ReturnType<typeof classifyStatementFxExpense>;
type MigrationPlan = Extract<Decision, { action: 'migrate' }>;
type MigrationResult =
  | (Decision & { candidate: Candidate })
  | (Extract<Decision, { action: 'existing' }> & { verified: true; backups: Record<string, string> | undefined })
  | (MigrationPlan & { id: string; backups: Record<string, string>; verified: true });

export async function migrateStatementFxExpense(p: Candidate, commit: boolean, d: StatementFxExpenseDependencies): Promise<MigrationResult> {
  validate(p); let ledger = commit ? await d.requireRun() : await d.readState(); assert(!hasPendingFxExpenseMigration(ledger), 'Pending FX expense migration requires investigation');
  const before = await snapshots(d), action = classifyStatementFxExpense(p, before.s, ledger, before.dashboards); if (!commit) return { ...action, candidate: p }; if (action.action === 'existing') return { ...action, verified: true, backups: ledger.statementFxExpenseMigrations![p.oldTransaction.id].backups };
  assert(d.expectedPlan && d.expectedPlan === action.planHash, 'Plan hash missing or changed'); const backups: Record<string, string> = {};
  for (const currency of ['CLP', 'USD'] as const) await withBudget(d, currency, async api => { const k = currency.toLowerCase() as 'clp' | 'usd'; eq(await d.snapshot(api), before.s[k], 'Budget changed before backup'); eq(await d.readDashboard(api), before.dashboards[k], 'Dashboard changed before backup'); backups[k] = await d.backup(api, currency, before.s[k]); await d.json(backups[k] + '/statement-fx-expense.json', { candidate: p, planHash: action.planHash, dashboard: before.dashboards[k] }); });
  eq(await snapshots(d), before, 'Budget changed before write'); ledger = await d.requireRun(); assert.equal((classifyStatementFxExpense(p, before.s, ledger, before.dashboards) as Partial<MigrationPlan>).planHash, action.planHash, 'Ledger changed before write');
  ledger.statementFxExpenseMigrations ??= {}; ledger.statementFxExpenseMigrations[p.oldTransaction.id] = { status: 'pending', candidate: p, planHash: action.planHash, backups }; await d.save(ledger);
  await withBudget(d, 'USD', async api => { eq(await d.snapshot(api), before.s.usd, 'USD changed before creation'); await d.requireRun(); await api.addTransactions(p.usd.account, [{ date: p.oldTransaction.date, amount: p.usd.amount, payee: p.usd.payee, category: p.usd.category, imported_id: p.oldTransaction.imported_id, notes: newNotes(p), cleared: false }], { runTransfers: false, learnCategories: false }); await api.sync(); });
  const intermediate = await snapshots(d); eq(intermediate.s.clp, before.s.clp, 'Original budget changed before deletion'); eq(intermediate.dashboards, before.dashboards, 'Dashboard changed before deletion'); verifyDestination(before.s.usd, intermediate.s.usd, p);
  await withBudget(d, 'CLP', async api => { eq(await d.snapshot(api), before.s.clp, 'CLP changed before deletion'); await d.requireRun(); await api.deleteTransaction(p.oldTransaction.id); await api.sync(); });
  const after = await snapshots(d); eq(after.dashboards, before.dashboards, 'Dashboard changed'); const id = verify(before.s, after.s, p); for (const k of ['clp', 'usd'] as const) await d.json(backups[k] + '/after.json', after.s[k]);
  ledger = await d.requireRun(); const audit = ledger.statementFxExpenseMigrations?.[p.oldTransaction.id]; assert.equal(audit?.status, 'pending'); eq(audit.candidate, p, 'Pending audit changed'); for (const source of p.sourceIds) eq(ledger.records[source], p.oldRecord, 'Source ledger changed during write');
  audit.newId = id; audit.verifiedAt = new Date().toISOString(); audit.status = 'complete'; for (const source of p.sourceIds) ledger.records[source] = mappedRecord(p, id, audit); await d.save(ledger); assert.equal(classifyStatementFxExpense(p, after.s, ledger, after.dashboards).action, 'existing');
  return { ...action, id, backups, verified: true };
}
