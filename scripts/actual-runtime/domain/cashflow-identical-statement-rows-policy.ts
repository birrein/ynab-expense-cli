import { isDeepStrictEqual } from 'node:util';
import { normalizeCashflowPayee } from './cashflow-classification-policy.ts';

type Row = Record<string, unknown>;

interface Candidate extends Row {
  type: string;
  account: string;
  date: string;
  amount: number;
  sourceId: string;
  sourceIds: string[];
  driveFileIds?: unknown;
  payeeName: string;
  distinctIdenticalStatementRows?: unknown;
}

interface Snapshot extends Row {
  transactions: Row[];
  payees: Row[];
}

interface Ledger extends Row {
  cashflows?: Record<string, Row | null | undefined>;
}

export type IdenticalStatementRowsValidation =
  | { action: 'review'; reason: string }
  | { action: 'valid' };

const review = (reason: string): IdenticalStatementRowsValidation => ({ action: 'review', reason });
const valid = (): IdenticalStatementRowsValidation => ({ action: 'valid' });
const merchantKey = (value: string): string => normalizeCashflowPayee(value)
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/gu, ' ');

export function validateDistinctIdenticalStatementRows(
  candidateInput: unknown,
  snapshotInput: unknown,
  ledgerInput: unknown,
  payeeAction: 'existing' | 'create' | undefined,
): IdenticalStatementRowsValidation {
  const c = candidateInput as Candidate;
  const s = snapshotInput as Snapshot;
  const ledger = ledgerInput as Ledger;
  const d = c.distinctIdenticalStatementRows as Row;
  const fields = ['statementFileId', 'priorTransaction', 'rowCount', 'priorOrdinal', 'newOrdinal', 'evidence', 'accounting'];
  const accountingFields = ['previousBill', 'payments', 'operations', 'financeCharges', 'currentBill'];
  if (c.type !== 'expense' || !d || typeof d !== 'object' || Array.isArray(d)
    || fields.some(key => !Object.hasOwn(d, key)) || Object.keys(d).some(key => ![...fields, 'otherMerchant'].includes(key))
    || !((c.driveFileIds ?? []) as unknown[]).includes(d.statementFileId)
    || d.rowCount !== 2 || d.priorOrdinal !== 1 || d.newOrdinal !== 2
    || typeof d.evidence !== 'string' || !d.evidence.trim() || payeeAction !== 'existing') {
    return review('Invalid identical statement rows evidence');
  }
  const v = d.accounting as Row;
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).length !== accountingFields.length
    || Object.keys(v).some(key => !accountingFields.includes(key))
    || accountingFields.some(key => !Number.isSafeInteger(v[key]) || (v[key] as number) < 0)) {
    return review('Invalid statement accounting');
  }
  const total = (v.previousBill as number) - (v.payments as number) + (v.operations as number)
    + (v.financeCharges as number);
  if (!Number.isSafeInteger(total) || Math.abs(total - (v.currentBill as number)) > 1000
    || Math.abs(total + c.amount - (v.currentBill as number)) <= 1000
    || (v.operations as number) < 2 * (-c.amount)) {
    return review('Statement totals do not corroborate two rows');
  }
  const t = d.priorTransaction as Row | null | undefined;
  const old = s.transactions.find(transaction => transaction.id === t?.id);
  const payee = s.payees.find(entry => entry.id === t?.payee && !entry.transfer_acct);
  const src = ledger.cashflows?.[t?.imported_id as string];
  if (!t || !old || !isDeepStrictEqual(old, t) || t.account !== c.account || t.date !== c.date || t.amount !== c.amount
    || t.transfer_id || t.is_parent || t.is_child || t.parent_id || t.schedule || t.tombstone
    || (t.subtransactions as unknown[] | undefined)?.length || typeof t.imported_id !== 'string'
    || !t.imported_id.endsWith(':row1of2')
    || c.sourceId !== t.imported_id.slice(0, -':row1of2'.length) + ':row2of2' || !payee?.name
    || normalizeCashflowPayee(payee.name as string) !== normalizeCashflowPayee(c.payeeName)
    || !String(t.notes ?? '').split('\n').includes('https://drive.google.com/file/d/' + d.statementFileId + '/view')
    || !String(t.notes ?? '').split('\n').includes('source=' + t.imported_id)) {
    return review('Conflicting identical statement row');
  }
  if (!src || src.type !== 'expense' || src.id !== t.id || src.currency !== (c as Row).currency
    || src.account !== t.account || src.date !== t.date || src.amount !== t.amount
    || (src.category ?? null) !== (t.category ?? null) || !['registered', 'review'].includes(src.status as string)
    || !src.verifiedAt || !Array.isArray(src.driveFileIds)
    || !(src.driveFileIds as unknown[]).includes(d.statementFileId)
    || !Array.isArray(src.sourceIds ?? [])
    || ((src.sourceIds ?? []) as unknown[]).some(id => c.sourceIds.includes(id as string))) {
    return review('Unverified identical statement row');
  }
  if (Object.hasOwn(d, 'otherMerchant')) {
    const o = d.otherMerchant as Row;
    const keys = ['priorTransaction', 'priorMerchant', 'evidence'];
    if (!o || typeof o !== 'object' || Array.isArray(o) || Object.keys(o).length !== keys.length
      || Object.keys(o).some(key => !keys.includes(key)) || typeof o.priorMerchant !== 'string'
      || !o.priorMerchant.trim() || typeof o.evidence !== 'string' || !o.evidence.trim()) {
      return review('Invalid other merchant evidence');
    }
    const other = o.priorTransaction as Row | null | undefined;
    const live = s.transactions.find(transaction => transaction.id === other?.id);
    const otherPayee = s.payees.find(entry => entry.id === other?.payee && !entry.transfer_acct);
    const entry = ledger.cashflows?.[other?.imported_id as string];
    if (!other || !live || !isDeepStrictEqual(other, live) || other.id === t.id || other.account !== c.account
      || other.date !== c.date || other.amount !== c.amount || other.transfer_id || other.is_parent || other.is_child
      || other.parent_id || other.schedule || other.tombstone || (other.subtransactions as unknown[] | undefined)?.length
      || typeof other.imported_id !== 'string' || !/^bank:[A-Za-z0-9:_-]+$/.test(other.imported_id)
      || other.imported_id === t.imported_id || other.imported_id === c.sourceId || !otherPayee?.name
      || normalizeCashflowPayee(otherPayee.name as string) !== normalizeCashflowPayee(o.priorMerchant)
      || merchantKey(otherPayee.name as string) === merchantKey(c.payeeName)
      || !String(other.notes ?? '').split('\n').includes('https://drive.google.com/file/d/' + d.statementFileId + '/view')
      || !String(other.notes ?? '').split('\n').includes('source=' + other.imported_id)) {
      return review('Conflicting other merchant row');
    }
    if (!entry || entry.type !== 'expense' || entry.id !== other.id || entry.currency !== (c as Row).currency
      || entry.account !== other.account || entry.date !== other.date || entry.amount !== other.amount
      || (entry.category ?? null) !== (other.category ?? null) || !['registered', 'review'].includes(entry.status as string)
      || !entry.verifiedAt || !Array.isArray(entry.driveFileIds)
      || !(entry.driveFileIds as unknown[]).includes(d.statementFileId)
      || !Array.isArray(entry.sourceIds ?? [])
      || ((entry.sourceIds ?? []) as unknown[]).some(id => c.sourceIds.includes(id as string)
        || ((src.sourceIds ?? []) as unknown[]).includes(id))) {
      return review('Unverified other merchant row');
    }
  }
  return valid();
}
