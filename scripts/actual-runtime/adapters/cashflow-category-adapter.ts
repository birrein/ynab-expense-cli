import type {
  CashflowCategoryApi,
  CashflowCategoryPorts,
} from '../application/resolve-cashflow-category.ts';
import type {
  CashflowCategoryLedger,
  CashflowCategorySnapshot,
} from '../domain/cashflow-category-policy.ts';

export interface CashflowCategoryAdapterDependencies {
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

export function createCashflowCategoryAdapter(dependencies: CashflowCategoryAdapterDependencies): CashflowCategoryPorts {
  return {
    supportedCurrencies: dependencies.supportedCurrencies,
    budgetSyncId: dependencies.budgetSyncId,
    connect: dependencies.connect,
    snapshot: dependencies.snapshot,
    backup: dependencies.backup,
    json: dependencies.json,
    readState: dependencies.readState,
    requireRun: dependencies.requireRun,
    save: dependencies.save,
  };
}
