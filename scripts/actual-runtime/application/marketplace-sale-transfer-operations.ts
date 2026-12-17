import assert from 'node:assert/strict';
import {
  classifyMarketplaceSaleTransfer,
  equalMarketplaceSaleTransferValues,
  marketplaceSaleIncomeNotes,
  marketplaceSaleTransferNotes,
  marketplaceSaleTransferPlanHash,
  verifyMarketplaceSaleTransfer,
  type MarketplaceSaleTransferAudit,
  type MarketplaceSaleTransferCandidate,
  type MarketplaceSaleTransferLedger,
  type MarketplaceSaleTransferResult,
  type MarketplaceSaleTransferSnapshot,
} from '../domain/marketplace-sale-transfer-policy.ts';

export { classifyMarketplaceSaleTransfer, marketplaceSourceConflict } from '../domain/marketplace-sale-transfer-policy.ts';

export interface MarketplaceSaleTransferApi {
  sync(): Promise<void>;
  shutdown(): Promise<void>;
  addTransactions(account: string, rows: Array<Record<string, unknown>>,
    options: { runTransfers: false; learnCategories: false }): Promise<void>;
  updateTransaction(id: string, updates: Record<string, unknown>): Promise<void>;
}
export interface MarketplaceSaleTransferPorts {
  budgets: Readonly<Record<string, { syncId: string }>>;
  expectedPlan?: string | null;
  requireRun(): Promise<MarketplaceSaleTransferLedger>;
  readState(): Promise<MarketplaceSaleTransferLedger>;
  connect(syncId: string): Promise<{ api: MarketplaceSaleTransferApi }>;
  snapshot(api: MarketplaceSaleTransferApi): Promise<MarketplaceSaleTransferSnapshot>;
  backup(api: MarketplaceSaleTransferApi, currency: string, before: MarketplaceSaleTransferSnapshot): Promise<string>;
  json(path: string, value: unknown): Promise<void>;
  save(ledger: MarketplaceSaleTransferLedger): Promise<void>;
}

export async function reconcileMarketplaceSaleTransfer(
  candidate: MarketplaceSaleTransferCandidate,
  commit: boolean,
  ports: MarketplaceSaleTransferPorts,
): Promise<Record<string, unknown>> {
  let ledger = commit ? await ports.requireRun() : await ports.readState();
  let { api } = await ports.connect(ports.budgets[candidate.currency].syncId);
  let before!: MarketplaceSaleTransferSnapshot;
  let action!: MarketplaceSaleTransferResult;
  let backupPath!: string;
  try {
    before = await ports.snapshot(api);
    action = classifyMarketplaceSaleTransfer(candidate, before, ledger);
    if (!commit) return { ...action, candidate, planHash: marketplaceSaleTransferPlanHash(candidate, before, action) };
    if (action.action === 'existing') return { ...action, verified: true,
      backup: ledger.marketplaceSaleTransfers![candidate.oldTransaction.id]!.backup };

    assert(ports.expectedPlan === marketplaceSaleTransferPlanHash(candidate, before, action), 'Preview missing or changed');
    backupPath = await ports.backup(api, candidate.currency, before);
    await ports.json(`${backupPath}/marketplace-sale-transfer.json`, { candidate });
    await api.sync();
    equalMarketplaceSaleTransferValues(await ports.snapshot(api), before, 'Budget changed');
    ledger = await ports.requireRun();
    equalMarketplaceSaleTransferValues(classifyMarketplaceSaleTransfer(candidate, before, ledger), action, 'Preview changed');
    ledger.marketplaceSaleTransfers ??= {};
    ledger.marketplaceSaleTransfers[candidate.oldTransaction.id] = { status: 'pending', candidate, backup: backupPath };
    await ports.save(ledger);
    await ports.requireRun();

    await api.addTransactions(candidate.originAccount, [{ date: candidate.settlementDate,
      amount: candidate.oldTransaction.amount, payee: candidate.incomePayee, category: candidate.incomeCategory,
      imported_id: candidate.settlementSource, notes: marketplaceSaleIncomeNotes(candidate), cleared: false }],
    { runTransfers: false, learnCategories: false });
    await api.updateTransaction(candidate.oldTransaction.id, { payee: action.transferPayee, category: null,
      notes: marketplaceSaleTransferNotes(candidate) });
    let ready = false;
    for (let i = 0; i < 50; i++) {
      const now = await ports.snapshot(api);
      const credit = now.transactions.find(x => x.id === candidate.oldTransaction.id);
      const leg = now.transactions.find(x => x.id === credit?.transfer_id);
      if (credit?.payee === action.transferPayee && credit.notes === marketplaceSaleTransferNotes(candidate)
        && leg?.transfer_id === credit.id) { ready = true; break; }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert(ready, 'Conversion incomplete: inspect pending audit and backup');
    await api.sync();
  } finally {
    await api.shutdown();
  }

  ({ api } = await ports.connect(ports.budgets[candidate.currency].syncId));
  try {
    const after = await ports.snapshot(api);
    const credit = after.transactions.find(x => x.id === candidate.oldTransaction.id);
    const incomeMatches = after.transactions.filter(x => x.imported_id === candidate.settlementSource);
    assert.equal(incomeMatches.length, 1);
    const auditIdentity = { incomeId: incomeMatches[0].id, legId: credit?.transfer_id };
    verifyMarketplaceSaleTransfer(candidate, after, auditIdentity, action);
    for (const key of ['accounts', 'categories', 'payees', 'rules', 'schedules'] as const)
      equalMarketplaceSaleTransferValues(after[key], before[key], 'Unrelated ' + key + ' changed');
    assert.equal(after.transactions.length, before.transactions.length + 2);
    const byId = new Map(after.transactions.map(row => [row.id, row]));
    assert.equal(byId.size, after.transactions.length);
    for (const row of before.transactions) if (row.id !== candidate.oldTransaction.id)
      equalMarketplaceSaleTransferValues(byId.get(row.id), row, 'Other transaction changed');
    equalMarketplaceSaleTransferValues(after.balances, before.balances, 'Balances changed');
    await ports.json(`${backupPath}/after.json`, after);
    ledger = await ports.requireRun();
    equalMarketplaceSaleTransferValues(ledger.marketplaceSaleTransfers?.[candidate.oldTransaction.id],
      { status: 'pending', candidate, backup: backupPath }, 'Pending audit changed');
    const completed: MarketplaceSaleTransferAudit = { status: 'complete', candidate, backup: backupPath,
      ...auditIdentity, verifiedAt: new Date().toISOString() };
    ledger.marketplaceSaleTransfers![candidate.oldTransaction.id] = completed;
    await ports.save(ledger);
    return { ...action, ...auditIdentity, verified: true, backup: backupPath };
  } finally {
    await api.shutdown();
  }
}
