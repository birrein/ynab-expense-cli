import type {
  CashflowNoteApi,
  CashflowNotePorts,
} from '../application/amend-cashflow-notes.ts';
import type {
  CashflowNoteLedger,
  CashflowNoteSnapshot,
} from '../domain/cashflow-note-policy.ts';

export interface CashflowNoteAdapterDependencies {
  BUDGETS: Readonly<Record<string, { syncId: string }>>;
  connect(syncId: string): Promise<{ api: CashflowNoteApi }>;
  snapshot(api: CashflowNoteApi): Promise<CashflowNoteSnapshot>;
  backup(api: CashflowNoteApi, currency: string, before: CashflowNoteSnapshot): Promise<string>;
  json(path: string, value: unknown): Promise<void>;
  readState(): Promise<CashflowNoteLedger>;
  requireRun(): Promise<CashflowNoteLedger>;
  save(ledger: CashflowNoteLedger): Promise<void>;
}

export function createCashflowNoteAdapter(dependencies: CashflowNoteAdapterDependencies): CashflowNotePorts {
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
