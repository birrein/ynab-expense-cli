import type {
  LinkedRefundCategoryApi,
  LinkedRefundCategoryPorts,
} from '../application/linked-refund-category-operations.ts';
import type {
  LinkedRefundCategoryBudgets,
  LinkedRefundCategoryLedger,
  LinkedRefundCategorySnapshot,
} from '../domain/linked-refund-category-policy.ts';

export interface LinkedRefundCategoryAdapterDependencies {
  budgets: LinkedRefundCategoryBudgets;
  expectedPlan?: string | null;
  connect(syncId: string): Promise<{ api: LinkedRefundCategoryApi }>;
  snapshot(api: LinkedRefundCategoryApi): Promise<LinkedRefundCategorySnapshot>;
  backup(api: LinkedRefundCategoryApi, currency: string, before: LinkedRefundCategorySnapshot): Promise<string>;
  json(path: string, value: unknown): Promise<void>;
  readState(): Promise<LinkedRefundCategoryLedger>;
  requireRun(): Promise<LinkedRefundCategoryLedger>;
  save(ledger: LinkedRefundCategoryLedger): Promise<void>;
  now?: () => string;
}

export function createLinkedRefundCategoryAdapter(
  dependencies: LinkedRefundCategoryAdapterDependencies,
): LinkedRefundCategoryPorts {
  return {
    BUDGETS: dependencies.budgets,
    expectedPlan: dependencies.expectedPlan,
    budgetSyncId: currency => dependencies.budgets[currency].syncId,
    connect: dependencies.connect,
    snapshot: dependencies.snapshot,
    backup: dependencies.backup,
    json: dependencies.json,
    readState: dependencies.readState,
    requireRun: dependencies.requireRun,
    save: dependencies.save,
    now: dependencies.now ?? (() => new Date().toISOString()),
  };
}
