import type {
  StatementCreditApi,
  StatementCreditPorts,
} from '../application/statement-credit-operations.ts';
import type {
  StatementCreditLedger,
  StatementCreditSnapshot,
  StatementCreditWidget,
} from '../domain/statement-credit-policy.ts';

export interface StatementCreditAdapterDependencies {
  BUDGETS: Readonly<Record<string, { syncId: string }>>;
  expectedPlan?: string | null;
  connect(syncId: string): Promise<{ api: StatementCreditApi; rt: unknown }>;
  snapshot(api: StatementCreditApi): Promise<StatementCreditSnapshot>;
  readDashboard(api: StatementCreditApi): Promise<StatementCreditWidget[]>;
  updateWidget(rt: unknown, widget: StatementCreditWidget): Promise<void>;
  backup(api: StatementCreditApi, currency: string, before: StatementCreditSnapshot): Promise<string>;
  json(path: string, value: unknown): Promise<void>;
  readState(): Promise<StatementCreditLedger>;
  requireRun(): Promise<StatementCreditLedger>;
  save(ledger: StatementCreditLedger): Promise<void>;
}

export function createStatementCreditAdapter(dependencies: StatementCreditAdapterDependencies): StatementCreditPorts {
  return {
    BUDGETS: dependencies.BUDGETS,
    expectedPlan: dependencies.expectedPlan,
    connect: dependencies.connect,
    snapshot: dependencies.snapshot,
    readDashboard: dependencies.readDashboard,
    updateWidget: dependencies.updateWidget,
    backup: dependencies.backup,
    json: dependencies.json,
    readState: dependencies.readState,
    requireRun: dependencies.requireRun,
    save: dependencies.save,
  };
}
