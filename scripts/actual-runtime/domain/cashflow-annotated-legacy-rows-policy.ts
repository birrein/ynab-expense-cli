import { isDeepStrictEqual } from 'node:util';
import { normalizeCashflowPayee } from './cashflow-classification-policy.ts';

type Row = Record<string, unknown>;

interface Candidate extends Row {
  type: unknown;
  date: unknown;
  account: unknown;
  amount: unknown;
  payeeName: unknown;
  driveFileIds?: unknown;
  distinctAnnotatedLegacyRows?: unknown;
}

interface Snapshot extends Row {
  transactions: Row[];
  categories: Row[];
}

export type AnnotatedLegacyRowsValidation =
  | { action: 'review'; reason: string }
  | { action: 'valid' };

const review = (reason: string): AnnotatedLegacyRowsValidation => ({ action: 'review', reason });
const valid = (): AnnotatedLegacyRowsValidation => ({ action: 'valid' });

export function validateDistinctAnnotatedLegacyRows(
  candidateInput: unknown,
  snapshotInput: unknown,
  payeeAction: unknown,
): AnnotatedLegacyRowsValidation {
  const c = candidateInput as Candidate;
  const s = snapshotInput as Snapshot;
  const d = c.distinctAnnotatedLegacyRows as Row;
  const fields = [
    'statementFileId', 'existingStatementDate', 'existingStatementDescriptor',
    'newStatementDescriptor', 'existingTransaction', 'evidence',
  ];
  if (c.type !== 'expense' || !Number.isFinite(Date.parse(c.date as string))
    || new Date((c.date as string) + 'T12:00:00Z').toISOString().slice(0, 10) !== c.date
    || !d || typeof d !== 'object' || Array.isArray(d) || Object.keys(d).length !== fields.length
    || Object.keys(d).some(key => !fields.includes(key))
    || typeof d.evidence !== 'string' || !d.evidence.trim()
    || !((c.driveFileIds ?? []) as unknown[]).includes(d.statementFileId)
    || typeof d.existingStatementDescriptor !== 'string' || !d.existingStatementDescriptor.trim()
    || typeof d.newStatementDescriptor !== 'string' || !d.newStatementDescriptor.trim()
    || normalizeCashflowPayee(d.existingStatementDescriptor) === normalizeCashflowPayee(d.newStatementDescriptor)
    || normalizeCashflowPayee(d.newStatementDescriptor) !== normalizeCashflowPayee(c.payeeName as string)
    || payeeAction !== 'existing') {
    return review('Invalid annotated legacy statement evidence');
  }

  const t = d.existingTransaction as Row;
  const old = s.transactions.find(transaction => transaction.id === t?.id);
  const dt = d.existingStatementDate;
  if (typeof dt !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(dt) || !Number.isFinite(Date.parse(dt))
    || new Date(dt + 'T12:00:00Z').toISOString().slice(0, 10) !== dt || dt === c.date
    || !t || typeof t.id !== 'string' || !t.id || !old || !isDeepStrictEqual(old, t)
    || t.date !== dt || t.account !== c.account || t.amount !== c.amount || t.payee || !t.category
    || !s.categories.some(category => category.id === t.category && !category.is_income)
    || typeof t.notes !== 'string' || !/[\p{L}]{3}/u.test(t.notes)
    || t.imported_id || t.transfer_id || t.is_parent || t.is_child || t.parent_id || t.schedule
    || t.reconciled || t.tombstone || (t.subtransactions as { length?: unknown } | null | undefined)?.length) {
    return review('Conflicting annotated legacy statement expense');
  }
  return valid();
}
