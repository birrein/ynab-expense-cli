import assert from 'node:assert/strict';
import { BUDGETS } from '../../actual-daily-policy.mjs';
import { classifyInvestmentFx, eq, notes, verifyNew, type InvestmentFxCandidate, type InvestmentFxCurrency,
  type InvestmentFxIds, type InvestmentFxLedger, type InvestmentFxSnapshot, type InvestmentFxSnapshots } from '../domain/investment-fx-policy.ts';
export { classifyInvestmentFx } from '../domain/investment-fx-policy.ts';

type BudgetCurrency = 'CLP' | 'USD';
interface InvestmentFxWrite {
  date: string; amount: number; category: string; payee: null; imported_id: string; notes: string; cleared: boolean;
}
export interface InvestmentFxApi {
  addTransactions(account: string, transactions: InvestmentFxWrite[], options: { runTransfers: false; learnCategories: false }): Promise<unknown>;
  sync(): Promise<unknown>;
  shutdown(): Promise<unknown>;
}
export interface InvestmentFxPorts {
  budgets?: Record<BudgetCurrency, { syncId: string }>;
  connect(syncId: string): Promise<{ api: InvestmentFxApi }>;
  snapshot(api: InvestmentFxApi): Promise<InvestmentFxSnapshot>;
  backup(api: InvestmentFxApi, currency: BudgetCurrency, snapshot: InvestmentFxSnapshot): Promise<string>;
  json(file: string, value: unknown): Promise<unknown>;
  readState(): Promise<InvestmentFxLedger>;
  requireRun(): Promise<InvestmentFxLedger>;
  save(ledger: InvestmentFxLedger): Promise<unknown>;
}
async function withBudget<T>(d: InvestmentFxPorts, currency: BudgetCurrency, fn: (api: InvestmentFxApi) => Promise<T>): Promise<T> {
  const { api } = await d.connect((d.budgets ?? BUDGETS)[currency].syncId);
  try { return await fn(api); } finally { await api.shutdown(); }
}
async function getSnapshots(d: InvestmentFxPorts): Promise<InvestmentFxSnapshots> {
  const out = {} as InvestmentFxSnapshots;
  for (const c of ['CLP', 'USD'] as const) out[c.toLowerCase() as InvestmentFxCurrency] = await withBudget(d, c, api => d.snapshot(api));
  return out;
}
export async function recordInvestmentFx(p: InvestmentFxCandidate, commit: boolean, d: InvestmentFxPorts) {
  let ledger = commit ? await d.requireRun() : await d.readState();
  if (ledger.investmentFxConversions?.[p.reference]?.status === 'pending') throw Error('Pending investment conversion requires investigation');
  const before = await getSnapshots(d), action = classifyInvestmentFx(p, before, ledger);
  if (!commit) return { ...action, candidate: p, note: 'Separate budget entries; verify report filters independently.' };
  if (action.action === 'existing') return { ...action, verified: true, backups: ledger.investmentFxConversions![p.reference].backups };
  const backups = {} as Record<InvestmentFxCurrency, string>;
  for (const c of ['CLP', 'USD'] as const) backups[c.toLowerCase() as InvestmentFxCurrency] = await withBudget(d, c, async api => {
    const k = c.toLowerCase() as InvestmentFxCurrency;
    eq(await d.snapshot(api), before[k], 'Budget changed before backup');
    const dir = await d.backup(api, c, before[k]);
    await d.json(dir + '/investment-fx.json', { candidate: p });
    return dir;
  });
  eq(await getSnapshots(d), before, 'Budget changed before conversion');
  ledger = await d.requireRun();
  classifyInvestmentFx(p, before, ledger);
  ledger.investmentFxConversions ??= {};
  ledger.investmentFxConversions[p.reference] = { status: 'pending', candidate: p, backups };
  await d.save(ledger);
  for (const c of ['CLP', 'USD'] as const) await withBudget(d, c, async api => {
    const k = c.toLowerCase() as InvestmentFxCurrency, leg = p[k];
    eq(await d.snapshot(api), before[k], `${c} budget changed before write`);
    await d.requireRun();
    await api.addTransactions(leg.account, [{ date: p.date, amount: leg.amount, category: leg.category,
      payee: null, imported_id: leg.sourceId, notes: notes(p), cleared: false }], { runTransfers: false, learnCategories: false });
    await api.sync();
  });
  const after = await getSnapshots(d), ids = {} as InvestmentFxIds;
  for (const k of ['clp', 'usd'] as const) {
    ids[k] = verifyNew(before[k], after[k], p, k);
    await d.json(backups[k] + '/after.json', after[k]);
  }
  ledger = await d.requireRun();
  const audit = ledger.investmentFxConversions?.[p.reference];
  assert.equal(audit?.status, 'pending');
  eq(audit.candidate, p, 'Pending audit changed');
  for (const id of p.gmailMessageIds) assert(!ledger.records?.[id], 'Gmail source already owned during conversion');
  audit.ids = ids;
  audit.status = 'complete';
  audit.verifiedAt = new Date().toISOString();
  ledger.records ??= {};
  for (const id of p.gmailMessageIds) ledger.records[id] = {
    transactionId: ids.clp, currency: 'CLP', account: p.clp.account, date: p.date, amount: p.clp.amount,
    category: p.clp.category, sourceIds: p.gmailMessageIds, status: 'registered',
    reason: 'Conversión propia documentada; no es ingreso económico.', verifiedAt: audit.verifiedAt,
    backup: backups.clp, investmentFxReference: p.reference,
  };
  await d.save(ledger);
  assert.equal(classifyInvestmentFx(p, after, ledger).action, 'existing');
  return { ...action, ids, backups, verified: true };
}
