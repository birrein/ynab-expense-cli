import { isDeepStrictEqual } from 'node:util';
import { normalizeCashflowPayee } from './cashflow-classification-policy.ts';

type Row = Record<string, unknown>;

interface Candidate extends Row {
  type: unknown;
  date: unknown;
  account: unknown;
  amount: unknown;
  payeeName: unknown;
  sourceIds: unknown;
  driveFileIds?: unknown;
  distinctLegacyStatementExpense?: unknown;
}

interface Snapshot extends Row {
  transactions: Row[];
  payees: Row[];
}

export type LegacyStatementExpenseValidation =
  | { action: 'review'; reason: string }
  | { action: 'valid' };

const review = (reason: string): LegacyStatementExpenseValidation => ({ action: 'review', reason });
const valid = (): LegacyStatementExpenseValidation => ({ action: 'valid' });

export function validateDistinctLegacyStatementExpense(
  candidateInput: unknown,
  snapshotInput: unknown,
  payeeAction: unknown,
): LegacyStatementExpenseValidation {
  const c = candidateInput as Candidate;
  const s = snapshotInput as Snapshot;
  const d = c.distinctLegacyStatementExpense as Row;
  const fields = [
    'statementFileId', 'existingReceiptId', 'newStatementDescriptor',
    'existingStatementDescriptor', 'existingTransaction', 'evidence',
  ];
  if (c.type !== 'expense' || !d || typeof d !== 'object' || Array.isArray(d)
    || Object.keys(d).length !== fields.length || Object.keys(d).some(key => !fields.includes(key))
    || typeof d.evidence !== 'string' || !d.evidence.trim()
    || typeof d.existingReceiptId !== 'string' || !/^[a-f0-9]{16}$/i.test(d.existingReceiptId)
    || (c.sourceIds as { includes(value: unknown): boolean }).includes(d.existingReceiptId)
    || !((c.driveFileIds ?? []) as unknown[]).includes(d.statementFileId)
    || typeof d.newStatementDescriptor !== 'string' || !d.newStatementDescriptor.trim()
    || typeof d.existingStatementDescriptor !== 'string' || !d.existingStatementDescriptor.trim()
    || normalizeCashflowPayee(d.newStatementDescriptor) === normalizeCashflowPayee(d.existingStatementDescriptor)
    || payeeAction !== 'existing') {
    return review('Invalid legacy statement evidence');
  }

  const t = d.existingTransaction as Row;
  const old = s.transactions.find(transaction => transaction.id === t?.id);
  const priorPayee = s.payees.find(payee => payee.id === t?.payee && !payee.transfer_acct);
  if (!t || !old || !isDeepStrictEqual(old, t) || typeof t.date !== 'string'
    || !/^\d{4}-\d\d-\d\d$/.test(t.date) || !Number.isFinite(Date.parse(t.date))
    || new Date(t.date + 'T12:00:00Z').toISOString().slice(0, 10) !== t.date || t.date === c.date
    || t.account !== c.account || t.amount !== c.amount || t.imported_id || t.transfer_id
    || t.is_parent || t.is_child || t.parent_id || (t.subtransactions as { length?: unknown } | null | undefined)?.length
    || !priorPayee?.name || normalizeCashflowPayee(priorPayee.name as string) === normalizeCashflowPayee(c.payeeName as string)) {
    return review('Conflicting legacy statement expense');
  }
  return valid();
}
