import type {
  StatementRefundApi,
  StatementRefundPorts,
} from '../application/statement-refund-operations.ts';
import {
  classifyStatementRefund,
  type StatementRefundBudgets,
  type StatementRefundLedger,
  type StatementRefundSnapshot,
} from '../domain/statement-refund-policy.ts';

export interface StatementRefundAdapterDependencies {
  budgets: StatementRefundBudgets;
  connect(syncId: string): Promise<{ api: StatementRefundApi }>;
  snapshot(api: StatementRefundApi): Promise<StatementRefundSnapshot>;
  backup(api: StatementRefundApi, currency: string, before: StatementRefundSnapshot): Promise<string>;
  json(path: string, value: unknown): Promise<void>;
  readState(): Promise<StatementRefundLedger>;
  requireRun(): Promise<StatementRefundLedger>;
  save(ledger: StatementRefundLedger): Promise<void>;
}

export function createStatementRefundAdapter(dependencies: StatementRefundAdapterDependencies): StatementRefundPorts {
  return {
    budgets: dependencies.budgets,
    connect: dependencies.connect,
    snapshot: dependencies.snapshot,
    backup: dependencies.backup,
    json: dependencies.json,
    readState: dependencies.readState,
    requireRun: dependencies.requireRun,
    save: dependencies.save,
    classify: (candidate, snapshot, ledger) => classifyStatementRefund(candidate, snapshot, ledger, dependencies.budgets),
  };
}
