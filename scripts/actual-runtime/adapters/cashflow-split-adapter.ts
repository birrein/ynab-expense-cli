import type {
  CashflowSplitApi,
  CashflowSplitPorts,
} from '../application/resolve-cashflow-split.ts';
import type {
  CashflowSplitLedger,
  CashflowSplitSnapshot,
} from '../domain/cashflow-split-policy.ts';

export interface CashflowSplitAdapterDependencies {
  BUDGETS: Readonly<Record<string, { syncId: string }>>;
  connect(syncId: string): Promise<{ api: CashflowSplitApi }>;
  snapshot(api: CashflowSplitApi): Promise<CashflowSplitSnapshot>;
  backup(api: CashflowSplitApi, currency: string, before: CashflowSplitSnapshot): Promise<string>;
  json(path: string, value: unknown): Promise<void>;
  readState(): Promise<CashflowSplitLedger>;
  requireRun(): Promise<CashflowSplitLedger>;
  save(ledger: CashflowSplitLedger): Promise<void>;
}

export function createCashflowSplitAdapter(dependencies: CashflowSplitAdapterDependencies): CashflowSplitPorts {
  return {
    BUDGETS: dependencies.BUDGETS,
    connect: dependencies.connect,
    snapshot: dependencies.snapshot,
    backup: dependencies.backup,
    json: dependencies.json,
    readState: dependencies.readState,
    requireRun: dependencies.requireRun,
    save: dependencies.save,
  };
}
