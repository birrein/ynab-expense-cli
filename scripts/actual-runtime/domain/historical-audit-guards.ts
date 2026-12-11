// Existing pending ledger entries still protect retained CLI operations.
// These types describe expected persisted records only; callers' values are not normalized.
interface HistoricalAccountMigration {
  status?: string | null;
}
interface PartialIncomeTransaction {
  id?: string | null;
  imported_id?: string | null;
}
interface PartialIncomeCandidate {
  oldTransaction: PartialIncomeTransaction;
  components: { transaction: PartialIncomeTransaction }[];
}
interface PartialIncomeDedup {
  status?: string | null;
  candidate?: PartialIncomeCandidate | null;
}
interface HistoricalAuditLedger {
  historicalAccountMigrations?: Record<string, HistoricalAccountMigration | null> | null;
  partialHistoricalIncomeDedups?: Record<string, PartialIncomeDedup | null> | null;
}

export function hasPendingPartialMigration(ledger: HistoricalAuditLedger): boolean {
  return Object.values(ledger.historicalAccountMigrations ?? {}).some(a => a?.status === 'pending');
}

export function pendingPartialIncomeConflict(c: unknown, ledger: HistoricalAuditLedger): boolean {
  const str = JSON.stringify(c);
  return Object.values(ledger.partialHistoricalIncomeDedups ?? {}).some(a => a?.status === 'pending' && a.candidate && [
    a.candidate.oldTransaction.id,
    ...a.candidate.components.flatMap(x => [x.transaction.id, x.transaction.imported_id]),
  ].some(v => v && str!.includes(v as string)));
}
