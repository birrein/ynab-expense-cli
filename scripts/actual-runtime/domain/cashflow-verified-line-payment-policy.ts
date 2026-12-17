import { isDeepStrictEqual } from 'node:util';
import { normalizeCashflowPayee } from './cashflow-classification-policy.ts';

interface Row extends Record<string, unknown> {}

interface Candidate extends Row {
  type: unknown;
  currency: unknown;
  account: unknown;
  destination: unknown;
  date: unknown;
  amount: unknown;
  sourceId: unknown;
  driveFileIds?: unknown[] | null;
  distinctVerifiedLinePayment?: unknown;
}

interface Snapshot extends Row {
  accounts: Row[];
  transactions: Row[];
  payees: Row[];
}

interface Ledger extends Row {
  cashflows?: Record<string, Row | null | undefined>;
}

export type CashflowVerifiedLinePaymentValidation =
  | { action: 'review'; reason: string }
  | { action: 'valid' };

const review = (reason: string): CashflowVerifiedLinePaymentValidation => ({ action: 'review', reason });
const valid = (): CashflowVerifiedLinePaymentValidation => ({ action: 'valid' });

export function validateDistinctVerifiedLinePayment(
  candidateInput: unknown,
  snapshotInput: unknown,
  ledgerInput: unknown,
): CashflowVerifiedLinePaymentValidation {
  const c = candidateInput as Candidate;
  const s = snapshotInput as Snapshot;
  const ledger = ledgerInput as Ledger;
  const d = c.distinctVerifiedLinePayment as Row;
  const fields = [
    'statementFileId', 'priorSource', 'priorOrigin', 'priorDestination', 'priorStatementDescriptor',
    'newStatementDescriptor', 'evidence',
  ];
  const validDate = (value: unknown): value is string => typeof value === 'string'
    && /^\d{4}-\d\d-\d\d$/.test(value)
    && Number.isFinite(Date.parse(value))
    && new Date(value + 'T12:00:00Z').toISOString().slice(0, 10) === value;
  if (c.type !== 'transfer' || !validDate(c.date) || !d || typeof d !== 'object' || Array.isArray(d)
    || Object.keys(d).length !== fields.length || Object.keys(d).some(key => !fields.includes(key))
    || !(c.driveFileIds ?? []).includes(d.statementFileId)
    || typeof d.priorSource !== 'string' || !/^bank:[A-Za-z0-9:_-]+$/.test(d.priorSource)
    || d.priorSource === c.sourceId || typeof d.evidence !== 'string' || !d.evidence.trim()
    || typeof d.priorStatementDescriptor !== 'string' || !d.priorStatementDescriptor.trim()
    || typeof d.newStatementDescriptor !== 'string' || !d.newStatementDescriptor.trim()
    || normalizeCashflowPayee(d.priorStatementDescriptor as string)
      === normalizeCashflowPayee(d.newStatementDescriptor as string)) {
    return review('Invalid verified line payment evidence');
  }

  const prior = d.priorOrigin as Row | null | undefined;
  const leg = d.priorDestination as Row | null | undefined;
  const priorLive = s.transactions.find(transaction => transaction.id === prior?.id);
  const legLive = s.transactions.find(transaction => transaction.id === leg?.id);
  const src = ledger.cashflows?.[d.priorSource];
  const destination = s.accounts.find(account => account.id === c.destination);
  if (!prior || !leg || !priorLive || !legLive || !isDeepStrictEqual(prior, priorLive)
    || !isDeepStrictEqual(leg, legLive) || typeof destination?.name !== 'string'
    || !destination.name.startsWith('Línea de Crédito ') || !validDate(prior.date)
    || prior.date >= (c.date as string)
    || Math.abs(Date.parse(prior.date) - Date.parse(c.date as string)) > 4 * 86400000
    || prior.date !== leg.date || prior.account !== c.account || leg.account !== c.destination
    || prior.amount !== c.amount || leg.amount !== -(c.amount as number) || prior.id === leg.id
    || prior.transfer_id !== leg.id || leg.transfer_id !== prior.id || prior.category || leg.category
    || prior.is_parent || prior.is_child || leg.is_parent || leg.is_child || prior.tombstone || leg.tombstone
    || prior.imported_id !== d.priorSource
    || prior.payee !== s.payees.find(payee => payee.transfer_acct === c.destination)?.id
    || leg.payee !== s.payees.find(payee => payee.transfer_acct === c.account)?.id
    || !String(prior.notes ?? '').split('\n').includes('source=' + d.priorSource)
    || !String(prior.notes ?? '').split('\n').includes('https://drive.google.com/file/d/' + d.statementFileId + '/view')) {
    return review('Conflicting verified line payment');
  }

  if (!src || src.type !== 'transfer' || src.id !== prior.id || src.counterpartId !== leg.id
    || src.currency !== c.currency || src.account !== c.account || src.destination !== c.destination
    || src.date !== prior.date || src.amount !== c.amount || src.status !== 'registered' || !src.verifiedAt
    || !Array.isArray(src.driveFileIds) || !src.driveFileIds.includes(d.statementFileId)) {
    return review('Unverified prior line payment');
  }
  return valid();
}
