import { isDeepStrictEqual } from 'node:util';
import { normalizeCashflowPayee } from './cashflow-classification-policy.ts';

interface Row extends Record<string, unknown> {}

interface Candidate extends Row {
  type: string;
  currency: string;
  account: string;
  date: string;
  amount: number;
  sourceId: string;
  sourceIds: string[];
  driveFileIds?: string[];
  category?: unknown;
  payeeName: string;
  distinctGmailStatementExpense?: unknown;
  distinctStatementRows?: unknown;
  distinctStatementExpense?: unknown;
}

interface Snapshot extends Row {
  transactions: Row[];
  payees: Row[];
  categories: Row[];
}

interface Ledger extends Row {
  records?: Record<string, Row | null | undefined>;
  cashflows?: Record<string, Row | null | undefined>;
}

export type CashflowStatementEvidenceValidation =
  | { action: 'review'; reason: string }
  | { action: 'valid' };

const review = (reason: string): CashflowStatementEvidenceValidation => ({ action: 'review', reason });
const valid = (): CashflowStatementEvidenceValidation => ({ action: 'valid' });
const merchantKey = (value: unknown): string => normalizeCashflowPayee(value as string)
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/gu, ' ');

export function validateDistinctGmailStatementExpense(
  candidateInput: unknown,
  snapshotInput: unknown,
  ledgerInput: unknown,
): CashflowStatementEvidenceValidation {
  const c = candidateInput as Candidate;
  const s = snapshotInput as Snapshot;
  const ledger = ledgerInput as Ledger;
  const d = c.distinctGmailStatementExpense as Row;
  const fields = [
    'statementFileId', 'priorTransaction', 'priorRecord', 'priorSourceId', 'priorStatementReference',
    'newStatementReference', 'priorStatementDescriptor', 'newStatementDescriptor', 'evidence',
  ];
  const text = (value: unknown): boolean => typeof value === 'string' && value.trim().length > 0;
  const validDate = (value: unknown): value is string => typeof value === 'string'
    && /^\d{4}-\d\d-\d\d$/.test(value)
    && Number.isFinite(Date.parse(value + 'T00:00:00Z'))
    && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;
  if (c.type !== 'expense' || !validDate(c.date) || !d || typeof d !== 'object' || Array.isArray(d)
    || Object.keys(d).length !== fields.length || fields.some(key => !Object.hasOwn(d, key))
    || !(c.driveFileIds ?? []).includes(d.statementFileId as string) || !c.sourceIds.length
    || !fields.slice(3).every(key => text(d[key]))
    || !/^\d{6,}$/.test(d.priorStatementReference as string)
    || !/^\d{6,}$/.test(d.newStatementReference as string)
    || d.priorStatementReference === d.newStatementReference
    || merchantKey(d.newStatementDescriptor) !== merchantKey(c.payeeName)
    || merchantKey(d.priorStatementDescriptor) === merchantKey(d.newStatementDescriptor)) {
    return review('Invalid Gmail statement evidence');
  }
  const t = d.priorTransaction as Row | null | undefined;
  const r = d.priorRecord as Row | null | undefined;
  const live = s.transactions.find(transaction => transaction.id === t?.id);
  const payee = s.payees.find(entry => entry.id === t?.payee && !entry.transfer_acct);
  if (!t || !r || !live || !isDeepStrictEqual(t, live) || !validDate(t.date)
    || t.account !== c.account || t.amount !== c.amount || t.date === c.date
    || Math.abs(Date.parse(t.date as string + 'T00:00:00Z') - Date.parse(c.date + 'T00:00:00Z')) > 4 * 86400000
    || t.transfer_id || t.is_parent || t.is_child || t.parent_id || t.tombstone || t.schedule || (t.subtransactions as unknown[] | undefined)?.length
    || t.imported_id !== 'gmail:' + d.priorSourceId || !payee?.name
    || merchantKey(payee.name) === merchantKey(c.payeeName)) {
    return review('Conflicting Gmail statement prior transaction');
  }
  if (r.transactionId !== t.id || r.currency !== c.currency || r.account !== t.account || r.date !== t.date
    || r.amount !== t.amount || r.payee !== payee.name || (r.category ?? null) !== (t.category ?? null)
    || r.status !== 'registered' || !r.verifiedAt || !r.backup || !Array.isArray(r.sourceIds)
    || !(r.sourceIds as unknown[]).length || !(r.sourceIds as unknown[]).includes(d.priorSourceId)
    || new Set(r.sourceIds as unknown[]).size !== (r.sourceIds as unknown[]).length) {
    return review('Unverified Gmail prior ledger');
  }
  for (const id of r.sourceIds as unknown[]) {
    if (typeof id !== 'string' || !/^[a-f0-9]{16}$/i.test(id) || c.sourceIds.includes(id)
      || !isDeepStrictEqual(ledger.records?.[id], r)
      || !String(t.notes ?? '').split('\n').includes('https://mail.google.com/mail/u/0/#all/' + id)
      || s.transactions.some(transaction => transaction.id !== t.id
        && (transaction.imported_id === 'gmail:' + id
          || String(transaction.notes ?? '').includes('https://mail.google.com/mail/u/0/#all/' + id)))) {
      return review('Gmail prior source conflict');
    }
  }
  for (const id of c.sourceIds) {
    if (ledger.records?.[id]
      || Object.entries(ledger.cashflows ?? {}).some(([key, value]) => key !== c.sourceId
        && ((value?.sourceIds as unknown[] | undefined) ?? []).includes(id))
      || s.transactions.some(transaction => transaction.imported_id !== c.sourceId
        && (transaction.imported_id === 'gmail:' + id
          || String(transaction.notes ?? '').includes('https://mail.google.com/mail/u/0/#all/' + id)))) {
      return review('New Gmail source conflict');
    }
  }
  if (s.transactions.some(transaction => transaction.imported_id !== c.sourceId
    && String(transaction.notes ?? '').split('\n').includes('source=' + c.sourceId))) {
    return review('New bank source conflict');
  }
  return valid();
}

export function validateDistinctStatementRows(
  candidateInput: unknown,
  snapshotInput: unknown,
  _ledgerInput: unknown,
): CashflowStatementEvidenceValidation {
  const c = candidateInput as Candidate;
  const s = snapshotInput as Snapshot;
  const d = c.distinctStatementRows as Row;
  const fields = ['statementFileId', 'statementDescriptor', 'evidence', 'matches'];
  if (c.type !== 'expense' || !d || typeof d !== 'object' || Array.isArray(d)
    || Object.keys(d).length !== fields.length || fields.some(key => !Object.hasOwn(d, key))
    || typeof d.statementDescriptor !== 'string' || !d.statementDescriptor.trim()
    || typeof d.evidence !== 'string' || !d.evidence.trim()
    || !(c.driveFileIds ?? []).includes(d.statementFileId as string)
    || !Array.isArray(d.matches) || !d.matches.length || !c.category) {
    return review('Invalid distinct statement rows evidence');
  }
  const payee = s.payees.find(entry => entry.name === c.payeeName && !entry.transfer_acct);
  const ids = new Set<unknown>();
  const dates = new Set<string>();
  if (!payee) return review('Distinct statement rows need an existing payee');
  for (const item of d.matches as unknown[]) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return review('Invalid distinct statement row');
    const row = item as Row;
    if (Object.keys(row).length !== 2 || !Object.hasOwn(row, 'transaction') || !Object.hasOwn(row, 'statementDate')) {
      return review('Invalid distinct statement row');
    }
    const t = row.transaction as Row | null | undefined;
    const actual = s.transactions.find(transaction => transaction.id === t?.id);
    const date = row.statementDate;
    if (typeof date !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(date) || !Number.isFinite(Date.parse(date))
      || new Date(date + 'T12:00:00Z').toISOString().slice(0, 10) !== date || date === c.date
      || ids.has(t?.id) || dates.has(date) || !actual || !isDeepStrictEqual(actual, t)
      || t!.date !== date || t!.account !== c.account || t!.amount !== c.amount || t!.payee !== payee.id
      || t!.category !== c.category || t!.transfer_id || t!.is_parent || t!.is_child || t!.parent_id
      || (t!.subtransactions as unknown[] | undefined)?.length) {
      return review('Conflicting distinct statement row');
    }
    ids.add(t!.id);
    dates.add(date);
  }
  return valid();
}

export function validateDistinctStatementExpense(
  candidateInput: unknown,
  snapshotInput: unknown,
  _ledgerInput: unknown,
): CashflowStatementEvidenceValidation {
  const c = candidateInput as Candidate;
  const s = snapshotInput as Snapshot;
  const d = c.distinctStatementExpense as Row;
  const allowed = ['existingId', 'existingSourceId', 'statementFileId', 'evidence'];
  if (c.type !== 'expense' || !d || typeof d !== 'object' || Array.isArray(d)
    || Object.keys(d).some(key => !allowed.includes(key))
    || typeof d.existingId !== 'string' || !d.existingId
    || typeof d.evidence !== 'string' || !d.evidence.trim()
    || typeof d.existingSourceId !== 'string' || !/^[a-f0-9]+$/.test(d.existingSourceId)
    || !c.sourceIds.length || c.sourceIds.includes(d.existingSourceId)
    || !(c.driveFileIds ?? []).includes(d.statementFileId as string)) {
    return review('Invalid distinct statement expense evidence');
  }
  const prior = s.transactions.find(transaction => transaction.id === d.existingId);
  const priorPayee = s.payees.find(entry => entry.id === prior?.payee);
  if (!prior || prior.account !== c.account || prior.amount !== c.amount || prior.date === c.date
    || prior.transfer_id || prior.is_parent || prior.is_child || prior.parent_id || !priorPayee?.name
    || (priorPayee.name as string).toLowerCase() === c.payeeName.toLowerCase()
    || !String(prior.notes ?? '').includes('https://mail.google.com/mail/u/0/#all/' + d.existingSourceId)
    || !String(prior.notes ?? '').includes('https://drive.google.com/file/d/' + d.statementFileId + '/view')) {
    return review('Conflicting distinct statement expense');
  }
  return valid();
}
