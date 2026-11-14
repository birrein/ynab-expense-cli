import assert from 'node:assert/strict';
import {
  classifyCashflowCategory,
  equalCashflowCategoryValues,
  resolvedCashflowCategoryTransaction,
  type CashflowCategoryAction,
  type CashflowCategoryCandidate,
  type CashflowCategoryLedger,
  type CashflowCategorySnapshot,
} from '../domain/cashflow-category-policy.ts';

export interface CashflowCategoryApi {
  shutdown(): Promise<void>;
  sync(): Promise<void>;
  updateTransaction(id: string, changes: { notes: string; category: string }): Promise<void>;
  getTransactions(account: string, startDate: string, endDate: string): Promise<Array<{ id: string; category: string | null }>>;
}

export interface CashflowCategoryPorts {
  supportedCurrencies: readonly string[];
  budgetSyncId(currency: string): string;
  connect(syncId: string): Promise<{ api: CashflowCategoryApi }>;
  snapshot(api: CashflowCategoryApi): Promise<CashflowCategorySnapshot>;
  backup(api: CashflowCategoryApi, currency: string, before: CashflowCategorySnapshot): Promise<string>;
  json(path: string, value: unknown): Promise<void>;
  readState(): Promise<CashflowCategoryLedger>;
  requireRun(): Promise<CashflowCategoryLedger>;
  save(ledger: CashflowCategoryLedger): Promise<void>;
}

export async function resolveCashflowCategory(
  candidate: CashflowCategoryCandidate,
  commit: boolean,
  ports: CashflowCategoryPorts,
): Promise<Record<string, unknown>> {
  let ledger = commit ? await ports.requireRun() : await ports.readState();
  let { api } = await ports.connect(ports.budgetSyncId(candidate.currency));
  let before: CashflowCategorySnapshot;
  let action: CashflowCategoryAction;
  let backupPath: string;

  try {
    before = await ports.snapshot(api);
    action = classifyCashflowCategory(candidate, before, ledger, ports.supportedCurrencies);
    if (!commit) return { ...action, candidate };
    if (action.action === 'existing') {
      return { ...action, verified: true, backup: ledger.cashflowCategoryResolutions?.[candidate.oldTransaction.id].backup };
    }

    backupPath = await ports.backup(api, candidate.currency, before);
    await ports.json(`${backupPath}/cashflow-category-resolution.json`, { candidate });
    await api.sync();
    equalCashflowCategoryValues(await ports.snapshot(api), before, 'Budget changed');
    classifyCashflowCategory(candidate, before, await ports.requireRun(), ports.supportedCurrencies);
    await api.updateTransaction(candidate.oldTransaction.id, { notes: action.newNotes, category: candidate.category });

    let resolved: { id: string; category: string | null } | undefined;
    for (let attempt = 0; attempt < 50; attempt++) {
      resolved = (await api.getTransactions(candidate.oldTransaction.account, candidate.oldTransaction.date, candidate.oldTransaction.date))
        .find(transaction => transaction.id === candidate.oldTransaction.id && transaction.category === candidate.category);
      if (resolved) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert(resolved, 'Update did not settle');
    equalCashflowCategoryValues(resolved, resolvedCashflowCategoryTransaction(candidate), 'Updated transaction differs');
    await api.sync();
  } finally {
    await api.shutdown();
  }

  ({ api } = await ports.connect(ports.budgetSyncId(candidate.currency)));
  try {
    const after = await ports.snapshot(api);
    equalCashflowCategoryValues(
      after.transactions.find(transaction => transaction.id === candidate.oldTransaction.id),
      resolvedCashflowCategoryTransaction(candidate),
      'Resolved transaction differs',
    );
    const { transactions: afterTransactions, ...afterOtherState } = after;
    const { transactions: beforeTransactions, ...beforeOtherState } = before;
    equalCashflowCategoryValues(afterOtherState, beforeOtherState, 'Unrelated state or balances changed');
    assert.equal(afterTransactions.length, beforeTransactions.length);
    const afterById = new Map(afterTransactions.map(transaction => [transaction.id, transaction]));
    for (const transaction of beforeTransactions) {
      if (transaction.id !== candidate.oldTransaction.id) {
        equalCashflowCategoryValues(afterById.get(transaction.id), transaction, 'Unrelated transaction changed');
      }
    }

    await ports.json(`${backupPath}/after.json`, after);
    ledger = await ports.requireRun();
    ledger.cashflowCategoryResolutions ??= {};
    ledger.cashflowCategoryResolutions[candidate.oldTransaction.id] = {
      candidate,
      backup: backupPath,
      verifiedAt: new Date().toISOString(),
    };
    ledger.cashflows ??= {};
    ledger.cashflows[candidate.sourceId] = {
      ...ledger.cashflows[candidate.sourceId],
      status: 'registered',
      category: candidate.category,
      categoryReason: null,
      categoryResolutionBackup: backupPath,
    };
    await ports.save(ledger);
    return { ...action, verified: true, backup: backupPath };
  } finally {
    await api.shutdown();
  }
}
