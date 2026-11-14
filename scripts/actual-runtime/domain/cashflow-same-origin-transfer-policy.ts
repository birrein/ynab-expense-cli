import { isDeepStrictEqual } from 'node:util';
import { normalizeCashflowPayee } from './cashflow-classification-policy.ts';

interface Row extends Record<string, unknown> {}

interface Candidate extends Row {
  type: unknown;
  account: unknown;
  destination: unknown;
  date: unknown;
  amount: unknown;
  sourceId: unknown;
  sourceIds: unknown[];
  driveFileIds?: unknown[] | null;
  distinctSameOriginTransfer?: unknown;
  currency: unknown;
}

interface Snapshot extends Row {
  transactions: Row[];
  payees: Row[];
}

interface Ledger extends Row {
  cashflows?: Record<string, Row | null | undefined>;
}

export type CashflowSameOriginTransferValidation =
  | { action: 'review'; reason: string }
  | { action: 'valid' };

const review = (reason: string): CashflowSameOriginTransferValidation => ({ action: 'review', reason });
const valid = (): CashflowSameOriginTransferValidation => ({ action: 'valid' });

export function validateDistinctSameOriginTransfer(
  candidateInput: unknown,
  snapshotInput: unknown,
  ledgerInput: unknown,
  isActiveAccount: (id: unknown) => boolean,
): CashflowSameOriginTransferValidation {
  const c = candidateInput as Candidate;
  const s = snapshotInput as Snapshot;
  const ledger = ledgerInput as Ledger;
  const d = c.distinctSameOriginTransfer as Row;
  const fields = [
    'statementFileId', 'recipientFileId', 'priorOrigin', 'priorDestination', 'priorStatementDescriptor',
    'newStatementDescriptor', 'evidence',
  ];
  const text = (value: unknown): boolean => typeof value === 'string' && value.trim().length > 0;
  if (c.type !== 'transfer' || !d || typeof d !== 'object' || Array.isArray(d)
    || fields.some(key => !Object.hasOwn(d, key))
    || Object.keys(d).some(key => ![...fields, 'priorSource'].includes(key))
    || !(c.driveFileIds ?? []).includes(d.statementFileId)
    || !(c.driveFileIds ?? []).includes(d.recipientFileId)
    || d.statementFileId === d.recipientFileId
    || !text(d.evidence)
    || !text(d.priorStatementDescriptor)
    || !text(d.newStatementDescriptor)
    || normalizeCashflowPayee(d.priorStatementDescriptor as string)
      === normalizeCashflowPayee(d.newStatementDescriptor as string)) {
    return review('Invalid same-origin transfer evidence');
  }

  const prior = d.priorOrigin as Row | null | undefined;
  const leg = d.priorDestination as Row | null | undefined;
  const live = s.transactions.find(transaction => transaction.id === prior?.id);
  const liveLeg = s.transactions.find(transaction => transaction.id === leg?.id);
  const validDate = (value: unknown): value is string => typeof value === 'string'
    && /^\d{4}-\d\d-\d\d$/.test(value)
    && Number.isFinite(Date.parse(value))
    && new Date(value + 'T12:00:00Z').toISOString().slice(0, 10) === value;
  if (!prior || !leg || !live || !liveLeg || !isDeepStrictEqual(prior, live) || !isDeepStrictEqual(leg, liveLeg)
    || prior.id === leg.id || prior.account !== c.account || leg.account === c.account || leg.account === c.destination
    || !isActiveAccount(leg.account) || !validDate(c.date) || !validDate(prior.date)
    || Math.abs(Date.parse(prior.date) - Date.parse(c.date as string)) > 4 * 86400000 || leg.date !== prior.date
    || prior.amount !== c.amount || leg.amount !== -(c.amount as number)
    || prior.transfer_id !== leg.id || leg.transfer_id !== prior.id || prior.category || leg.category
    || prior.is_parent || prior.is_child || leg.is_parent || leg.is_child || prior.parent_id || leg.parent_id
    || (prior.subtransactions as { length?: unknown } | null | undefined)?.length
    || (leg.subtransactions as { length?: unknown } | null | undefined)?.length
    || prior.tombstone || leg.tombstone
    || s.payees.filter(payee => payee.transfer_acct === leg.account).length !== 1
    || s.payees.filter(payee => payee.transfer_acct === c.account).length !== 1
    || prior.payee !== s.payees.find(payee => payee.transfer_acct === leg.account)?.id
    || leg.payee !== s.payees.find(payee => payee.transfer_acct === c.account)?.id) {
    return review('Conflicting same-origin historical transfer');
  }

  if (Object.hasOwn(d, 'priorSource')) {
    const src = ledger.cashflows?.[d.priorSource as string];
    const sourceLine = 'source=' + d.priorSource;
    if (typeof d.priorSource !== 'string' || !/^bank:[A-Za-z0-9:_-]+$/.test(d.priorSource)
      || d.priorSource === c.sourceId || prior.imported_id !== d.priorSource || leg.imported_id
      || prior.schedule || leg.schedule || !src || src.type !== 'transfer' || src.id !== prior.id
      || src.counterpartId !== leg.id || src.currency !== c.currency || src.account !== c.account
      || src.destination !== leg.account || src.date !== prior.date || src.amount !== c.amount
      || src.status !== 'registered' || !src.verifiedAt || !src.backup || !Array.isArray(src.sourceIds)
      || !src.sourceIds.length || new Set(src.sourceIds).size !== src.sourceIds.length
      || src.sourceIds.some(id => typeof id !== 'string' || !/^[a-f0-9]+$/.test(id) || c.sourceIds.includes(id))
      || !String(prior.notes ?? '').split('\n').includes(sourceLine)
      || !String(leg.notes ?? '').split('\n').includes(sourceLine)
      || src.sourceIds.some(id => ![prior, leg].every(transaction =>
        String(transaction.notes ?? '').split('\n').includes('https://mail.google.com/mail/u/0/#all/' + id)))) {
      return review('Unverified same-origin prior transfer');
    }
  } else if (prior.imported_id || leg.imported_id || prior.notes || leg.notes) {
    return review('Conflicting same-origin historical transfer');
  }
  return valid();
}
