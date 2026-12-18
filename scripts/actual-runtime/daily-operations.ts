import { mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { dailyRoot as root, readDailyState, dailyStateStore, dailyWriteLock } from './adapters/daily-state-reader.ts';
import { santiagoCalendarClock } from './adapters/santiago-calendar-clock.ts';
import { pendingStatementCreditConflict, reservedStatementCreditConflict } from './domain/statement-credit-policy.ts';
import { uberCashReservedSourceConflict, hasPendingMixedComponent, mixedComponentSourceConflict, hasPendingMixedSplit, mixedSplitSourceConflict } from './domain/retired-uber-source-guards.ts';
import { BUDGETS } from './domain/daily-policy.ts';
import { equal, snapshot as readSnapshot } from './application/daily-snapshot.ts';
import { createDailyAdministrativeOperations, type DailyAdministrativeApi, type DailyAdministrativeRuntime } from './application/daily-administrative-operations.ts';
import { createDailyRemovalOperations, type DailyRemovalApi, type DailyRemovalSnapshot } from './application/daily-removal-operations.ts';
import { createDailyInstallmentOperations, type DailyInstallmentApi, type DailyInstallmentSnapshot } from './application/daily-installment-schedules.ts';
import { createDailyExpenseOperations, type DailyExpenseApi } from './application/daily-expense-operations.ts';
import { createDailyFinancialDispatcher } from './application/daily-financial-dispatcher.ts';
import type { DailyState } from './domain/daily-policy.ts';

type DailySdk = DailyAdministrativeApi & DailyRemovalApi & DailyInstallmentApi & DailyExpenseApi &
  Parameters<typeof readSnapshot>[0] & {
    init(options: { serverURL: string; sessionToken: string; dataDir: string }): Promise<DailyAdministrativeRuntime>;
    downloadBudget(syncId: string): Promise<unknown>;
    exportBudget(): Promise<Uint8Array>;
  };
type DailyLedger = Awaited<ReturnType<Parameters<typeof createDailyFinancialDispatcher>[0]['state']>> & {
  activeRun?: { id?: string };
  records: Record<string, Record<string, unknown>>;
};
type DailySnapshot = Awaited<ReturnType<typeof readSnapshot>> & DailyRemovalSnapshot & DailyInstallmentSnapshot;

// The installed SDK and persisted JSON are the opaque boundary. These views
// describe fields used by the existing flows; their validation still belongs
// to the original readers and individual use cases.
const snapshot = readSnapshot as (api: unknown) => Promise<DailySnapshot>;
const state = readDailyState as unknown as () => Promise<DailyLedger>;
const mixedSplitPending = (ledger: unknown) => hasPendingMixedSplit(ledger as Parameters<typeof hasPendingMixedSplit>[0]);
const mixedComponentPending = (ledger: unknown) => hasPendingMixedComponent(ledger as Parameters<typeof hasPendingMixedComponent>[0]);
const mixedSplitConflict = (candidate: unknown, ledger: unknown) => mixedSplitSourceConflict(candidate, ledger as Parameters<typeof mixedSplitSourceConflict>[1]);
const mixedComponentConflict = (candidate: unknown, ledger: unknown) => mixedComponentSourceConflict(candidate, ledger as Parameters<typeof mixedComponentSourceConflict>[1]);
const reconstructionConflict = (candidate: Parameters<typeof uberCashReservedSourceConflict>[0], ledger: unknown) => uberCashReservedSourceConflict(candidate, ledger as Parameters<typeof uberCashReservedSourceConflict>[1]);

// The isolated CLI fixtures replace this binding before importing the SDK.
const apiPath=new URL('./node_modules/@actual-app/api/dist/index.js', import.meta.url).href;
let args: string[] = [];
// Only directories created by this process are eligible for successful-run cleanup.
const temporaryClients: string[] = [];
const option = (key: string): string | null | undefined => {
  const index = args.indexOf(key);
  return index < 0 ? null : args[index + 1];
};
const today = (): string => santiagoCalendarClock.today();
const json = async (path: string, value: unknown): Promise<void> => writeFile(path, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
await mkdir(root, { recursive: true, mode: 0o700 });
async function save(value: Record<string, unknown>): Promise<void> { return dailyStateStore.writeAtomically(value as DailyState); }
async function requireRun(): Promise<DailyLedger> {
  const current = await state();
  assert(current.activeRun && current.activeRun.id === option('--run-id'), 'Run lease missing or owned by another execution');
  return current;
}
function assertNoPendingCrossCurrencyDebt(ledger: Record<string, unknown>): void {
  const value = ledger as Record<string, Record<string, { status?: string } | null> | undefined>;
  assert(!Object.values(value.crossCurrencyDebtTransfers ?? {}).some(item => item?.status === 'pending'), 'Pending cross-currency debt transfer requires investigation');
  assert(!Object.values(value.transferPostingDateCorrections ?? {}).some(item => item?.status === 'pending'), 'Pending transfer posting date correction requires investigation');
  assert(!Object.values(value.ownedTransferPostingDateCorrections ?? {}).some(item => item?.status === 'pending'), 'Pending owned transfer posting date correction requires investigation');
  assert(!Object.values(value.incomeStatementDateCorrections ?? {}).some(item => item?.status === 'pending'), 'Pending income statement date correction requires investigation');
  assert(!Object.values(value.expenseStatementDateCorrections ?? {}).some(item => item?.status === 'pending'), 'Pending expense statement date correction requires investigation');
  assert(!pendingStatementCreditConflict(ledger as Parameters<typeof pendingStatementCreditConflict>[0]), 'Pending statement credit requires investigation');
}
async function connect(syncId?: string): Promise<{ api: DailySdk; rt: DailyAdministrativeRuntime }> {
 const api=await import(apiPath);
 const token=execFileSync('/usr/bin/security',['find-generic-password','-a','actual-server','-s','actual-budget-session-token','-w'],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 const dataDir=await mkdtemp(root+'/client-');
 temporaryClients.push(dataDir);
 const sdk = api as DailySdk;
 const rt=await sdk.init({serverURL:process.env.ACTUAL_SERVER_URL||'http://127.0.0.1:5006',sessionToken:token,dataDir});
 try { if(syncId) await sdk.downloadBudget(syncId); }
 catch(error) { await sdk.shutdown(); throw error; }
 return { api: sdk, rt };
}
async function backup(api: unknown, currency: string, before: unknown): Promise<string> {
 const dir=root+'/backups/'+Date.now()+'-'+currency; await mkdir(dir,{recursive:true,mode:0o700});
 await writeFile(dir+'/budget.zip',await (api as Pick<DailySdk, 'exportBudget'>).exportBudget(),{mode:0o600,flag:'wx'});
 await json(dir+'/before.json',before); return dir;
}
const { installmentFinancial, remainingInstallmentFinancial, remainingInstallmentsFinancial, scheduleAmendmentFinancial, scheduleNotesAmendmentFinancial } = createDailyInstallmentOperations({
 BUDGETS, connect, snapshot, backup, json, requireRun, save, equal,
});
const { removeCandidate } = createDailyRemovalOperations({
 BUDGETS, requireRun, state, assertNoPendingCrossCurrencyDebt, connect, snapshot, backup, json, equal, save,
 reservedStatementCreditConflict, hasPendingMixedSplit: mixedSplitPending, mixedSplitSourceConflict: mixedSplitConflict,
 mixedComponentSourceConflict: mixedComponentConflict, hasPendingMixedComponent: mixedComponentPending, uberCashReservedSourceConflict: reconstructionConflict,
});
const { expenseFinancial } = createDailyExpenseOperations({ BUDGETS, connect, snapshot, backup, json, requireRun, readState: state, save, equal });
const { financial } = createDailyFinancialDispatcher({
 BUDGETS, root, option, dailyWriteLock, connect, snapshot, backup, requireRun, state, save, json,
 assertNoPendingCrossCurrencyDebt, today, equal, installmentFinancial, remainingInstallmentFinancial,
 remainingInstallmentsFinancial, scheduleAmendmentFinancial, scheduleNotesAmendmentFinancial, expenseFinancial,
});
async function withSuppliedArgs<T>(suppliedArgs: readonly string[], operation: () => Promise<T>): Promise<T> {
 args = [...suppliedArgs];
 return operation();
}
export const financialCommandOperations = {
 plan: (suppliedArgs: readonly string[], candidate: unknown) => withSuppliedArgs(suppliedArgs, () => financial(candidate, false)),
 apply: (suppliedArgs: readonly string[], candidate: unknown) => withSuppliedArgs(suppliedArgs, () => financial(candidate, true)),
 remove: (suppliedArgs: readonly string[], candidate: unknown, commit: boolean) => withSuppliedArgs(suppliedArgs, () => removeCandidate(candidate as Parameters<typeof removeCandidate>[0], commit)),
};
const { inventory: inventoryBudgets, snapshot: createSnapshot, adoptBudgets } = createDailyAdministrativeOperations({
 BUDGETS, root, hasCommit: () => args.includes('--commit'), assertNoPendingCrossCurrencyDebt, hasPendingMixedSplit: mixedSplitPending, hasPendingMixedComponent: mixedComponentPending,
 connect, state, snapshot, backup, json, equal,
});
export const administrativeCommandOperations = {
 inventory: (suppliedArgs: readonly string[]) => withSuppliedArgs(suppliedArgs, inventoryBudgets),
 snapshot: (suppliedArgs: readonly string[], currency: string | null | undefined) => withSuppliedArgs(suppliedArgs, () => createSnapshot(currency as string)),
 adoptBudgets: (suppliedArgs: readonly string[]) => withSuppliedArgs(suppliedArgs, adoptBudgets),
};
export const commandHandlers = {};

export async function cleanupTemporaryClients(): Promise<void> {
 for(const dataDir of temporaryClients){
  try{await rm(dataDir,{recursive:true});}
  catch(error){const message = (error as { message?: string }).message; console.error('Warning: temporary client cleanup failed for '+dataDir+': '+message);}
 }
}
