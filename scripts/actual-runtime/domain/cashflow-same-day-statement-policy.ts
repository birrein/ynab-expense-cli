import { isDeepStrictEqual } from 'node:util';
import { normalizeCashflowPayee } from './cashflow-classification-policy.ts';

type Row = Record<string, unknown>;

interface Candidate extends Row {
  type: unknown;
  date: unknown;
  account: unknown;
  amount: unknown;
  sourceId: unknown;
  sourceIds: unknown;
  currency: unknown;
  payeeName: unknown;
  driveFileIds?: unknown;
  distinctSameDayStatementExpense?: unknown;
}

interface Snapshot extends Row {
  transactions: Row[];
  payees: Row[];
}

interface Ledger extends Row {
  cashflows?: Record<string, Row | null | undefined>;
}

export type SameDayStatementExpenseValidation =
  | { action: 'review'; reason: string }
  | { action: 'valid' };

const review = (reason: string): SameDayStatementExpenseValidation => ({ action: 'review', reason });
const valid = (): SameDayStatementExpenseValidation => ({ action: 'valid' });
const merchantKey = (value: string): string => normalizeCashflowPayee(value)
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/gu, ' ');

export function validateDistinctSameDayStatementExpense(
  candidateInput: unknown,
  snapshotInput: unknown,
  ledgerInput: unknown,
): SameDayStatementExpenseValidation {
  const c = candidateInput as Candidate;
  const s = snapshotInput as Snapshot;
  const ledger = ledgerInput as Ledger;
  const d = c.distinctSameDayStatementExpense as Row;
  const fields = ['statementFileId', 'priorMerchant', 'newMerchant', 'priorTransaction', 'evidence'];
  if (c.type !== 'expense' || !Number.isFinite(Date.parse(c.date as string))
    || new Date((c.date as string) + 'T12:00:00Z').toISOString().slice(0, 10) !== c.date
    || !d || typeof d !== 'object' || Array.isArray(d) || Object.keys(d).length !== fields.length
    || Object.keys(d).some(key => !fields.includes(key))
    || !((c.driveFileIds ?? []) as unknown[]).includes(d.statementFileId)
    || typeof d.evidence !== 'string' || !d.evidence.trim()
    || typeof d.priorMerchant !== 'string' || !d.priorMerchant.trim()
    || typeof d.newMerchant !== 'string'
    || normalizeCashflowPayee(d.newMerchant) !== normalizeCashflowPayee(c.payeeName as string)
    || merchantKey(d.priorMerchant) === merchantKey(d.newMerchant)) {
    return review('Invalid same-day statement evidence');
  }
  const t = d.priorTransaction as Row;
  const old = s.transactions.find(transaction => transaction.id === t?.id);
  const payee = s.payees.find(entry => entry.id === t?.payee && !entry.transfer_acct);
  const src = ledger.cashflows?.[t?.imported_id as string];
  if (!t || typeof t.id !== 'string' || !t.id || !old || !isDeepStrictEqual(old, t)
    || t.account !== c.account || t.date !== c.date || t.amount !== c.amount
    || t.transfer_id || t.is_parent || t.is_child || t.parent_id || t.schedule || t.tombstone
    || (t.subtransactions as { length?: unknown } | null | undefined)?.length
    || typeof t.imported_id !== 'string' || !/^bank:[A-Za-z0-9:_-]+$/.test(t.imported_id)
    || t.imported_id === c.sourceId || !payee?.name
    || normalizeCashflowPayee(payee.name as string) !== normalizeCashflowPayee(d.priorMerchant)
    || !String(t.notes ?? '').split('\n').includes('https://drive.google.com/file/d/' + d.statementFileId + '/view')
    || !String(t.notes ?? '').split('\n').includes('source=' + t.imported_id)) {
    return review('Conflicting same-day statement expense');
  }
  if (!src || src.type !== 'expense' || src.id !== t.id || src.currency !== c.currency
    || src.account !== t.account || src.date !== t.date || src.amount !== t.amount
    || (src.category ?? null) !== (t.category ?? null) || !['registered', 'review'].includes(src.status as string)
    || !src.verifiedAt || !Array.isArray(src.driveFileIds)
    || !(src.driveFileIds as unknown[]).includes(d.statementFileId)
    || !Array.isArray(src.sourceIds ?? [])
    || ((src.sourceIds ?? []) as unknown[]).some(id => (c.sourceIds as unknown[]).includes(id))) {
    return review('Unverified same-day statement source');
  }
  return valid();
}
