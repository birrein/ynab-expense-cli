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
  sourceIds: unknown[];
  driveFileIds?: unknown[] | null;
  distinctLegacyLineMatch?: unknown;
}

interface Snapshot extends Row {
  accounts: Row[];
  transactions: Row[];
  payees: Row[];
}

interface Ledger extends Row {
  cashflows?: Record<string, Row | null | undefined>;
  historicalAccountMigrations?: Record<string, Row | null | undefined>;
}

export type CashflowLegacyLineValidation =
  | { action: 'review'; reason: string }
  | { action: 'valid' };

const review = (reason: string): CashflowLegacyLineValidation => ({ action: 'review', reason });
const valid = (): CashflowLegacyLineValidation => ({ action: 'valid' });

function migratedLegacyLinePair(c: Candidate, s: Snapshot, ledger: Ledger): { prior: Row; counterpart: Row } | null {
  const r = ledger.cashflows?.[c.sourceId as string], d = c.distinctLegacyLineMatch;
  if (!r || r.status !== 'registered' || !r.verifiedAt || !isDeepStrictEqual(r.distinctLegacyLineMatch, d)) return null;
  for (const key of ['type', 'currency', 'account', 'destination', 'date', 'amount', 'evidence', 'counterpartyEvidence', 'sourceIds', 'driveFileIds']) {
    if (!isDeepStrictEqual(r[key], c[key])) return null;
  }
  const registered = s.transactions.filter(transaction => transaction.imported_id === c.sourceId);
  if (registered.length !== 1 || registered[0].id !== r.id || registered[0].transfer_id !== r.counterpartId) return null;
  const candidates: Array<{ prior: Row; counterpart: Row }> = [];
  for (const migration of Object.values(ledger.historicalAccountMigrations ?? {})) {
    const audit = migration as Row | null | undefined;
    if (audit?.status !== 'complete' || !audit.backup || !audit.verifiedAt
      || typeof audit.sourceAccount !== 'string' || typeof audit.destinationAccount !== 'string'
      || audit.sourceAccount === audit.destinationAccount || !Array.isArray(audit.legacyLineMappings)) continue;
    for (const value of audit.legacyLineMappings) {
      const mapping = value as Row | null | undefined;
      if (!mapping || mapping.sourceId !== c.sourceId
        || !isDeepStrictEqual(mapping.oldPrior, (d as Row).priorTransaction)
        || !isDeepStrictEqual(mapping.oldCounterpart, (d as Row).priorCounterpart)
        || !mapping.oldPrior || !mapping.oldCounterpart
        || (mapping.oldCounterpart as Row).account !== audit.sourceAccount) continue;
      const oldPayees = s.payees.filter(payee => payee.transfer_acct === audit.sourceAccount);
      const newPayees = s.payees.filter(payee => payee.transfer_acct === audit.destinationAccount);
      if (oldPayees.length !== 1 || newPayees.length !== 1 || (mapping.oldPrior as Row).payee !== oldPayees[0].id) continue;
      if (!isDeepStrictEqual(mapping.newPrior, { ...(mapping.oldPrior as Row), payee: newPayees[0].id })
        || !isDeepStrictEqual(mapping.newCounterpart, { ...(mapping.oldCounterpart as Row), account: audit.destinationAccount })) continue;
      candidates.push({ prior: mapping.newPrior as Row, counterpart: mapping.newCounterpart as Row });
    }
  }
  return candidates.length === 1 ? candidates[0] : null;
}

export function validateDistinctLegacyLineMatch(
  candidateInput: unknown,
  snapshotInput: unknown,
  ledgerInput: unknown,
  isActiveAccount: (id: unknown) => boolean,
): CashflowLegacyLineValidation {
  const c = candidateInput as Candidate;
  const s = snapshotInput as Snapshot;
  const ledger = ledgerInput as Ledger;
  const d = c.distinctLegacyLineMatch as Row;
  const fields = [
    'statementFileId', 'priorStatementDate', 'priorReceiptId', 'priorStatementDescriptor',
    'newStatementDescriptor', 'priorTransaction', 'priorCounterpart', 'evidence',
  ];
  const validDate = (value: unknown): value is string => typeof value === 'string'
    && /^\d{4}-\d\d-\d\d$/.test(value)
    && Number.isFinite(Date.parse(value))
    && new Date(value + 'T12:00:00Z').toISOString().slice(0, 10) === value;
  if (c.type !== 'transfer' || !validDate(c.date) || !d || typeof d !== 'object' || Array.isArray(d)
    || Object.keys(d).length !== fields.length || Object.keys(d).some(key => !fields.includes(key))
    || !(c.driveFileIds ?? []).includes(d.statementFileId)
    || typeof d.priorReceiptId !== 'string' || !/^[a-f0-9]{16}$/i.test(d.priorReceiptId)
    || c.sourceIds.includes(d.priorReceiptId) || !validDate(d.priorStatementDate)
    || d.priorStatementDate === c.date
    || Math.abs(Date.parse(d.priorStatementDate) - Date.parse(c.date as string)) > 4 * 86400000
    || typeof d.evidence !== 'string' || !d.evidence.trim()
    || typeof d.priorStatementDescriptor !== 'string' || !d.priorStatementDescriptor.trim()
    || typeof d.newStatementDescriptor !== 'string' || !d.newStatementDescriptor.trim()
    || normalizeCashflowPayee(d.priorStatementDescriptor as string) === normalizeCashflowPayee(d.newStatementDescriptor as string)) {
    return review('Invalid legacy line evidence');
  }
  const migrated = migratedLegacyLinePair(c, s, ledger);
  const prior = migrated?.prior ?? d.priorTransaction as Row | null | undefined;
  const actual = s.transactions.find(transaction => transaction.id === prior?.id);
  const src = s.accounts.find(account => account.id === c.account);
  const dst = s.accounts.find(account => account.id === c.destination);
  const isLine = (account: Row | undefined): boolean => typeof account?.name === 'string'
    && account.name.startsWith('Línea de Crédito ');
  const draw = isLine(src) && !isLine(dst), payment = !isLine(src) && isLine(dst);
  if (!prior || typeof prior.id !== 'string' || !prior.id || !actual || !isDeepStrictEqual(actual, prior)
    || !validDate(prior.date)
    || Math.abs(Date.parse(prior.date as string) - Date.parse(d.priorStatementDate as string)) > 86400000
    || prior.is_parent || prior.is_child || prior.parent_id || prior.tombstone || prior.schedule
    || (prior.subtransactions as { length?: unknown } | null | undefined)?.length
    || typeof prior.notes !== 'string' || !prior.notes.trim()
    || typeof prior.imported_id !== 'string' || !prior.imported_id.startsWith('financisto-csv-') || (!draw && !payment)) {
    return review('Conflicting legacy line match');
  }
  if (draw) {
    if (prior.account !== c.destination || prior.amount !== -(c.amount as number) || prior.transfer_id
      || !prior.payee || !prior.category || d.priorCounterpart !== null) return review('Conflicting legacy deposit');
  }
  if (payment) {
    const other = migrated?.counterpart ?? d.priorCounterpart as Row | null | undefined;
    const live = s.transactions.find(transaction => transaction.id === other?.id);
    if (prior.account !== c.account || prior.amount !== c.amount || prior.category || !other || !live
      || !isDeepStrictEqual(live, other) || other.account === c.destination || other.account === c.account
      || !isActiveAccount(other.account) || other.id === prior.id || other.amount !== -(prior.amount as number)
      || other.date !== prior.date || other.category || other.is_parent || other.is_child || other.parent_id
      || other.tombstone || prior.transfer_id !== other.id || other.transfer_id !== prior.id
      || prior.payee !== s.payees.find(payee => payee.transfer_acct === other.account)?.id
      || other.payee !== s.payees.find(payee => payee.transfer_acct === c.account)?.id) {
      return review('Conflicting legacy card payment');
    }
  }
  return valid();
}
