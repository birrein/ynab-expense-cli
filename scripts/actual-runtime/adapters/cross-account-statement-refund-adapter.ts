import type {
  CrossAccountStatementRefundApi,
  CrossAccountStatementRefundPorts,
} from '../application/cross-account-statement-refund-operations.ts';
import {
  classifyCrossAccountStatementRefund,
  type CrossAccountStatementRefundBudgets,
  type CrossAccountStatementRefundCandidate,
  type CrossAccountStatementRefundLedger,
  type CrossAccountStatementRefundSnapshot,
} from '../domain/cross-account-statement-refund-policy.ts';

export interface CrossAccountStatementRefundAdapterDependencies {
  BUDGETS: CrossAccountStatementRefundBudgets;
  expectedPlan?: string | null;
  connect(syncId: string): Promise<{ api: CrossAccountStatementRefundApi }>;
  snapshot(api: CrossAccountStatementRefundApi): Promise<CrossAccountStatementRefundSnapshot>;
  backup(api: CrossAccountStatementRefundApi, currency: string, before: CrossAccountStatementRefundSnapshot): Promise<string>;
  json(path: string, value: unknown): Promise<void>;
  readState(): Promise<CrossAccountStatementRefundLedger>;
  requireRun(): Promise<CrossAccountStatementRefundLedger>;
  save(ledger: CrossAccountStatementRefundLedger): Promise<void>;
}

export function createCrossAccountStatementRefundAdapter(
  dependencies: CrossAccountStatementRefundAdapterDependencies,
): CrossAccountStatementRefundPorts {
  return {
    expectedPlan: dependencies.expectedPlan,
    connect: dependencies.connect,
    snapshot: dependencies.snapshot,
    backup: dependencies.backup,
    json: dependencies.json,
    readState: dependencies.readState,
    requireRun: dependencies.requireRun,
    save: dependencies.save,
    budgetSyncId: currency => dependencies.BUDGETS[currency].syncId,
    classify: (candidate: CrossAccountStatementRefundCandidate, snapshot: CrossAccountStatementRefundSnapshot,
      ledger: CrossAccountStatementRefundLedger) => classifyCrossAccountStatementRefund(candidate, snapshot, ledger, dependencies.BUDGETS),
  };
}
