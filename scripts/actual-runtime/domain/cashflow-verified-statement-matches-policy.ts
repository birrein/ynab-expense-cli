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
  distinctVerifiedStatementMatches?: unknown;
}

interface Snapshot extends Row {
  transactions: Row[];
  payees: Row[];
}

interface Ledger extends Row {
  cashflows?: Record<string, Row | null | undefined>;
}

export type VerifiedStatementMatchesValidation =
  | { action: 'review'; reason: string }
  | { action: 'valid' };

const review = (reason: string): VerifiedStatementMatchesValidation => ({ action: 'review', reason });
const valid = (): VerifiedStatementMatchesValidation => ({ action: 'valid' });

export function validateDistinctVerifiedStatementMatches(
  candidateInput: unknown,
  snapshotInput: unknown,
  ledgerInput: unknown,
): VerifiedStatementMatchesValidation {
  const c = candidateInput as Candidate;
  const s = snapshotInput as Snapshot;
  const ledger = ledgerInput as Ledger;
  const d = c.distinctVerifiedStatementMatches as Row;
  const fields = ['statementFileId', 'newStatementDescriptor', 'evidence', 'matches'];
  if (c.type !== 'expense' || !Number.isFinite(Date.parse(c.date as string))
    || new Date((c.date as string) + 'T12:00:00Z').toISOString().slice(0, 10) !== c.date
    || !d || typeof d !== 'object' || Array.isArray(d) || Object.keys(d).length !== fields.length
    || Object.keys(d).some(key => !fields.includes(key))
    || !((c.driveFileIds ?? []) as unknown[]).includes(d.statementFileId)
    || typeof d.evidence !== 'string' || !d.evidence.trim()
    || typeof d.newStatementDescriptor !== 'string'
    || normalizeCashflowPayee(d.newStatementDescriptor) !== normalizeCashflowPayee(c.payeeName as string)
    || !Array.isArray(d.matches) || d.matches.length < 2) {
    return review('Invalid verified statement match evidence');
  }
  const ids = new Set<unknown>();
  const sources = new Set<unknown>();
  const descriptors = new Set<unknown>([normalizeCashflowPayee(d.newStatementDescriptor)]);
  for (const row of d.matches as Row[]) {
    if (!row || typeof row !== 'object' || Array.isArray(row) || Object.keys(row).length !== 2
      || !Object.hasOwn(row, 'transaction') || typeof row.statementDescriptor !== 'string') {
      return review('Invalid verified statement row');
    }
    const t = row.transaction as Row;
    const old = s.transactions.find(transaction => transaction.id === t?.id);
    const p = s.payees.find(payee => payee.id === t?.payee && !payee.transfer_acct);
    const descriptor = normalizeCashflowPayee(row.statementDescriptor);
    const src = ledger.cashflows?.[t?.imported_id as string];
    if (!t || typeof t.id !== 'string' || !t.id || !old || !isDeepStrictEqual(old, t)
      || typeof t.date !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(t.date)
      || !Number.isFinite(Date.parse(t.date))
      || new Date(t.date + 'T12:00:00Z').toISOString().slice(0, 10) !== t.date
      || t.date === c.date || t.account !== c.account || t.amount !== c.amount || t.transfer_id
      || t.is_parent || t.is_child || t.parent_id || t.schedule || t.tombstone
      || (t.subtransactions as { length?: unknown } | null | undefined)?.length
      || typeof t.imported_id !== 'string' || !/^bank:[A-Za-z0-9:_-]+$/.test(t.imported_id)
      || t.imported_id === c.sourceId || !p?.name || descriptor.length < 6
      || !(normalizeCashflowPayee(p.name as string)).startsWith(descriptor)
      || descriptors.has(descriptor) || ids.has(t.id) || sources.has(t.imported_id)
      || !String(t.notes ?? '').split('\n').includes('https://drive.google.com/file/d/' + d.statementFileId + '/view')
      || !String(t.notes ?? '').split('\n').includes('source=' + t.imported_id)) {
      return review('Conflicting verified statement row');
    }
    if (!src || src.type !== 'expense' || src.id !== t.id || src.currency !== c.currency
      || src.account !== c.account || src.date !== t.date || src.amount !== t.amount
      || (src.category ?? null) !== (t.category ?? null) || !['registered', 'review'].includes(src.status as string)
      || !src.verifiedAt || !Array.isArray(src.driveFileIds)
      || !(src.driveFileIds as unknown[]).includes(d.statementFileId)
      || !Array.isArray(src.sourceIds ?? [])
      || ((src.sourceIds ?? []) as unknown[]).some(id => (c.sourceIds as unknown[]).includes(id))) {
      return review('Unverified prior statement source');
    }
    ids.add(t.id);
    sources.add(t.imported_id);
    descriptors.add(descriptor);
  }
  return valid();
}
