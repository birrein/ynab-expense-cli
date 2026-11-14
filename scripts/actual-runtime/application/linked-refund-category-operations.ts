import assert from 'node:assert/strict';
import {
  classifyLinkedRefundCategory,
  equalLinkedRefundCategoryValues,
  linkedRefundCategoryPlanHash,
  type LinkedRefundCategoryAction,
  type LinkedRefundCategoryBudgets,
  type LinkedRefundCategoryCandidate,
  type LinkedRefundCategoryLedger,
  type LinkedRefundCategorySnapshot,
} from '../domain/linked-refund-category-policy.ts';

export interface LinkedRefundCategoryApi {
  shutdown(): Promise<void>;
  sync(): Promise<void>;
  updateTransaction(id: string, changes: Record<string, unknown>): Promise<void>;
}

export interface LinkedRefundCategoryPorts {
  BUDGETS: LinkedRefundCategoryBudgets;
  expectedPlan?: string | null;
  budgetSyncId(currency: string): string;
  connect(syncId: string): Promise<{ api: LinkedRefundCategoryApi }>;
  snapshot(api: LinkedRefundCategoryApi): Promise<LinkedRefundCategorySnapshot>;
  backup(api: LinkedRefundCategoryApi, currency: string, before: LinkedRefundCategorySnapshot): Promise<string>;
  json(path: string, value: unknown): Promise<void>;
  readState(): Promise<LinkedRefundCategoryLedger>;
  requireRun(): Promise<LinkedRefundCategoryLedger>;
  save(ledger: LinkedRefundCategoryLedger): Promise<void>;
  now(): string;
}

export async function resolveLinkedRefundCategory(
  candidate: LinkedRefundCategoryCandidate,
  commit: boolean,
  ports: LinkedRefundCategoryPorts,
): Promise<Record<string, unknown>> {
  let ledger = commit ? await ports.requireRun() : await ports.readState();
  let { api } = await ports.connect(ports.budgetSyncId(candidate.currency));
  let before: LinkedRefundCategorySnapshot;
  let action: LinkedRefundCategoryAction;
  let backupPath: string;

  try {
    before = await ports.snapshot(api);
    action = classifyLinkedRefundCategory(candidate, before, ledger, ports.BUDGETS);
    if (!commit) return { ...action, candidate, planHash: linkedRefundCategoryPlanHash(candidate, before, action) };
    if (action.action === 'existing') {
      return { ...action, verified: true, backup: ledger.linkedRefundCategoryResolutions![candidate.refundSource].backup };
    }

    assert(ports.expectedPlan === linkedRefundCategoryPlanHash(candidate, before, action), 'Preview missing or changed');
    backupPath = await ports.backup(api, candidate.currency, before);
    await ports.json(`${backupPath}/linked-refund-category.json`, { candidate });
    await api.sync();
    equalLinkedRefundCategoryValues(await ports.snapshot(api), before, 'Budget changed');
    ledger = await ports.requireRun();
    equalLinkedRefundCategoryValues(classifyLinkedRefundCategory(candidate, before, ledger, ports.BUDGETS), action, 'Preview changed');
    ledger.linkedRefundCategoryResolutions ??= {};
    ledger.linkedRefundCategoryResolutions[candidate.refundSource] = { status: 'pending', candidate, backup: backupPath };
    await ports.save(ledger);
    await ports.requireRun();
    await api.updateTransaction(candidate.purchase.id, { category: candidate.category });
    await api.updateTransaction(candidate.refund.id, { category: candidate.category, notes: action.newRefundNotes });
    await api.sync();
  } finally {
    await api.shutdown();
  }

  ({ api } = await ports.connect(ports.budgetSyncId(candidate.currency)));
  try {
    const after = await ports.snapshot(api);
    for (const key of ['accounts', 'categories', 'payees', 'rules', 'schedules', 'balances'] as const) {
      equalLinkedRefundCategoryValues(after[key], before[key], 'Unrelated ' + key + ' changed');
    }
    assert.equal(after.transactions.length, before.transactions.length);
    const transactionsById = new Map(after.transactions.map(transaction => [transaction.id, transaction]));
    assert.equal(transactionsById.size, after.transactions.length);
    for (const transaction of before.transactions) {
      const expected = transaction.id === candidate.purchase.id
        ? { ...transaction, category: candidate.category }
        : transaction.id === candidate.refund.id
          ? { ...transaction, category: candidate.category, notes: action.newRefundNotes }
          : transaction;
      equalLinkedRefundCategoryValues(transactionsById.get(transaction.id), expected, 'Transaction changed unexpectedly');
    }

    await ports.json(`${backupPath}/after.json`, after);
    ledger = await ports.requireRun();
    equalLinkedRefundCategoryValues(ledger.linkedRefundCategoryResolutions?.[candidate.refundSource],
      { status: 'pending', candidate, backup: backupPath }, 'Resolution intent changed');
    equalLinkedRefundCategoryValues(ledger.crossAccountStatementRefunds?.[candidate.refundSource], candidate.refundAudit,
      'Refund audit changed');
    for (const sourceId of candidate.purchaseRecord.sourceIds) {
      equalLinkedRefundCategoryValues(ledger.records?.[sourceId], candidate.purchaseRecord, 'Purchase record changed');
    }
    equalLinkedRefundCategoryValues(ledger.records?.[candidate.refundAudit.candidate.merchantMessageId],
      candidate.refundRecord, 'Refund record changed');

    const verifiedAt = ports.now();
    for (const sourceId of candidate.purchaseRecord.sourceIds) {
      ledger.records![sourceId] = { ...candidate.purchaseRecord, category: candidate.category, status: 'registered',
        reason: null, categoryResolvedAt: verifiedAt, categoryResolutionBackup: backupPath };
    }
    ledger.records![candidate.refundAudit.candidate.merchantMessageId] = {
      ...candidate.refundRecord, category: candidate.category, status: 'registered', reason: null,
      categoryResolvedAt: verifiedAt, categoryResolutionBackup: backupPath,
    };
    ledger.linkedRefundCategoryResolutions![candidate.refundSource] = {
      status: 'complete', candidate, backup: backupPath, verifiedAt,
    };
    await ports.save(ledger);
    return { ...action, verified: true, backup: backupPath };
  } finally {
    await api.shutdown();
  }
}
