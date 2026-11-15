import { isDeepStrictEqual } from 'node:util';
import type {
  CashflowAction,
  CashflowCandidate,
  CashflowLedger,
  CashflowPorts,
  CashflowSnapshot,
  CashflowApi,
} from '../application/cashflow-operations.ts';

type NativeCashflowPolicy = {
  classifyCashflow(candidate: CashflowCandidate, snapshot: CashflowSnapshot, ledger?: CashflowLedger, readbackId?: string | null): CashflowAction;
  notes(candidate: CashflowCandidate): string;
};

const policyModulePath: string = '../domain/cashflow-policy.ts';
const cashflowPolicy = await import(policyModulePath) as NativeCashflowPolicy;

export interface CashflowAdapterDependencies {
  budgets: Readonly<Record<string, { syncId: string }>>;
  connect(syncId: string): Promise<{ api: CashflowApi }>;
  snapshot(api: CashflowApi): Promise<CashflowSnapshot>;
  backup(api: CashflowApi, currency: string, before: CashflowSnapshot): Promise<string>;
  json(path: string, value: unknown): Promise<void>;
  readState(): Promise<CashflowLedger>;
  requireRun(): Promise<CashflowLedger>;
  save(ledger: CashflowLedger): Promise<void>;
  equal(actual: unknown, expected: unknown, message?: string): void;
}

export function createCashflowAdapter(dependencies: CashflowAdapterDependencies): CashflowPorts {
  return {
    budgets: dependencies.budgets,
    connect: dependencies.connect,
    snapshot: dependencies.snapshot,
    backup: dependencies.backup,
    json: dependencies.json,
    readState: dependencies.readState,
    requireRun: dependencies.requireRun,
    save: dependencies.save,
    equal: dependencies.equal,
    same: isDeepStrictEqual,
    notes: candidate => cashflowPolicy.notes(candidate),
    classify: (candidate, snapshot, ledger, readbackId) =>
      cashflowPolicy.classifyCashflow(candidate, snapshot, ledger, readbackId),
  };
}
