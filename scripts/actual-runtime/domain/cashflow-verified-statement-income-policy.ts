import { isDeepStrictEqual } from 'node:util';

type Row = Record<string, unknown>;

interface Candidate extends Row {
  type: unknown;
  date: unknown;
  payeeName: unknown;
  sourceId: unknown;
  sourceIds: unknown;
  driveFileIds?: unknown;
  distinctVerifiedStatementIncome?: unknown;
  currency?: unknown;
  account?: unknown;
  amount?: unknown;
  category?: unknown;
  evidence?: unknown;
}

interface Snapshot extends Row { payees: Row[]; transactions: Row[] }
interface Ledger extends Row {
  records?: Record<string, Row | null | undefined>;
  cashflows?: Record<string, Row | null | undefined>;
  distinctInterestIntents?: Record<string, Row | null | undefined>;
}

export type VerifiedStatementIncomeValidation =
  | { action: 'review'; reason: string }
  | { action: 'valid' };

const review = (reason: string): VerifiedStatementIncomeValidation => ({ action: 'review', reason });
const valid = (): VerifiedStatementIncomeValidation => ({ action: 'valid' });

export function validateDistinctVerifiedStatementIncome(
  candidateInput: unknown,
  snapshotInput: unknown,
  ledgerInput: unknown,
  readbackId: unknown,
): VerifiedStatementIncomeValidation {
  const c = candidateInput as Candidate;
  const s = snapshotInput as Snapshot;
  const ledger = ledgerInput as Ledger;
  const d = c.distinctVerifiedStatementIncome as Row;
  if (c.type !== 'income' || !d || typeof d !== 'object' || Array.isArray(d)
    || Object.keys(d).sort().join(',') !== 'evidence,matches' || typeof d.evidence !== 'string'
    || d.evidence.trim().length < 20 || !Array.isArray(d.matches) || !d.matches.length
    || !(c.driveFileIds as { length: number } | null | undefined ?? []).length) {
    return review('Invalid distinct statement income evidence');
  }
  const validDate = (value: unknown): value is string => typeof value === 'string'
    && /^\d{4}-\d\d-\d\d$/.test(value) && Number.isFinite(Date.parse(value + 'T00:00:00Z'))
    && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;
  if (!validDate(c.date)) return review('Invalid statement income date');
  const payee = s.payees.find(value => value.name === c.payeeName && !value.transfer_acct);
  const ids = new Set<unknown>();
  const sources = new Set<unknown>();
  const dates = new Set<unknown>();
  if (!payee) return review('Statement income needs an existing payee');
  const own = ledger.cashflows?.[c.sourceId as string];
  const ownTx = s.transactions.filter(value => value.imported_id === c.sourceId);
  const intent = ledger.distinctInterestIntents?.[c.sourceId as string];
  if (intent?.status === 'pending'
    && !(readbackId && ownTx.length === 1 && ownTx[0].id === readbackId && isDeepStrictEqual(intent.candidate, c))) {
    return review('Pending interest intent requires investigation');
  }
  if (ownTx.length && !own && !(readbackId && intent?.status === 'pending'
    && isDeepStrictEqual(intent.candidate, c) && ownTx.length === 1 && ownTx[0].id === readbackId)) {
    return review('Existing income source lacks verified audit');
  }
  if (ownTx.some(value => value.is_parent || value.is_child || value.parent_id || (value.subtransactions as { length?: unknown } | null | undefined)?.length
    || value.tombstone || value.schedule || value.transfer_id || value.reconciled)) {
    return review('Income structure changed');
  }
  if (intent?.status === 'complete' && (!own || !isDeepStrictEqual(intent.candidate, c)
    || intent.id !== own.id || intent.backup !== own.backup || intent.verifiedAt !== own.verifiedAt)) {
    return review('Completed interest intent conflicts');
  }
  if (intent && !['pending', 'complete'].includes(intent.status as string)) return review('Invalid interest intent');
  if (own && (!ownTx.length || ownTx.length !== 1 || own.id !== ownTx[0].id || own.status !== 'registered'
    || !own.verifiedAt || own.type !== 'income' || own.currency !== c.currency || own.account !== c.account
    || own.date !== c.date || own.amount !== c.amount || own.category !== c.category
    || !isDeepStrictEqual(own.sourceIds, c.sourceIds) || !isDeepStrictEqual(own.driveFileIds, c.driveFileIds ?? [])
    || own.evidence !== c.evidence || !isDeepStrictEqual(own.distinctVerifiedStatementIncome, d))) {
    return review('New income source already claimed');
  }
  const claimed = [c.sourceId, ...(c.sourceIds as unknown[])];
  const ownId = ownTx.length === 1 ? ownTx[0].id : null;
  for (const [key, value] of Object.entries(ledger.records ?? {})) {
    if (claimed.some(id => key === id || ((value?.sourceIds ?? []) as { includes(value: unknown): boolean }).includes(id))) {
      return review('Income source claimed by record');
    }
  }
  for (const [key, value] of Object.entries(ledger.cashflows ?? {})) {
    if (key !== c.sourceId && claimed.some(id => key === id
      || ((value?.sourceIds ?? []) as { includes(value: unknown): boolean }).includes(id))) {
      return review('Income source claimed by cashflow');
    }
  }
  for (const transaction of s.transactions) {
    if (transaction.id !== ownId && claimed.some(id => transaction.imported_id === id
      || transaction.imported_id === 'gmail:' + (id as string)
      || String(transaction.notes ?? '').split('\n').includes('source=' + (id as string))
      || String(transaction.notes ?? '').includes('https://mail.google.com/mail/u/0/#all/' + (id as string)))) {
      return review('Income source claimed by transaction');
    }
  }
  for (const row of d.matches as Row[]) {
    if (!row || typeof row !== 'object' || Array.isArray(row)
      || Object.keys(row).sort().join(',') !== 'statementFileId,transaction'
      || typeof row.statementFileId !== 'string' || !/^[A-Za-z0-9_-]{8,}$/.test(row.statementFileId)) {
      return review('Invalid prior income evidence');
    }
    const transaction = row.transaction as Row;
    const actual = s.transactions.find(value => value.id === transaction?.id);
    const source = ledger.cashflows?.[transaction?.imported_id as string];
    if (!transaction || !actual || !isDeepStrictEqual(actual, transaction)
      || !/^bank:[A-Za-z0-9:_-]+$/.test((transaction.imported_id as string | null | undefined) ?? '')
      || transaction.imported_id === c.sourceId || ids.has(transaction.id) || sources.has(transaction.imported_id)
      || dates.has(transaction.date) || transaction.date === c.date || !validDate(transaction.date)
      || Math.abs(Date.parse(transaction.date + 'T00:00:00Z') - Date.parse(c.date + 'T00:00:00Z')) > 4 * 86400000
      || transaction.account !== c.account || transaction.amount !== c.amount || transaction.payee !== payee.id
      || transaction.category !== c.category || transaction.transfer_id || transaction.is_parent || transaction.is_child
      || transaction.parent_id || (transaction.subtransactions as { length?: unknown } | null | undefined)?.length || transaction.tombstone || transaction.schedule
      || !String(transaction.notes ?? '').split('\n').includes('https://drive.google.com/file/d/' + row.statementFileId + '/view')
      || !String(transaction.notes ?? '').split('\n').includes('source=' + (transaction.imported_id as string))) {
      return review('Conflicting prior income transaction');
    }
    if (s.transactions.filter(value => value.imported_id === transaction.imported_id).length !== 1) {
      return review('Prior income source duplicated');
    }
    for (const [key, value] of Object.entries(ledger.records ?? {})) {
      if (key === transaction.imported_id
        || ((value?.sourceIds ?? []) as { includes(value: unknown): boolean }).includes(transaction.imported_id)) {
        return review('Prior source claimed by record');
      }
    }
    for (const [key, value] of Object.entries(ledger.cashflows ?? {})) {
      if (key !== transaction.imported_id && (key === transaction.imported_id
        || ((value?.sourceIds ?? []) as { includes(value: unknown): boolean }).includes(transaction.imported_id))) {
        return review('Prior source claimed by cashflow');
      }
    }
    if (s.transactions.some(value => value.id !== transaction.id && (value.imported_id === transaction.imported_id
      || String(value.notes ?? '').split('\n').includes('source=' + String(transaction.imported_id))))) {
      return review('Prior source claimed by transaction');
    }
    if (!source || source.type !== 'income' || source.id !== transaction.id || source.currency !== c.currency
      || source.account !== transaction.account || source.date !== transaction.date || source.amount !== transaction.amount
      || source.category !== transaction.category || source.status !== 'registered' || !source.verifiedAt
      || !Array.isArray(source.driveFileIds) || !source.driveFileIds.includes(row.statementFileId)) {
      return review('Unverified prior income ledger');
    }
    if (!Array.isArray(source.sourceIds ?? [])) return review('Invalid prior income sources');
    for (const message of (source.sourceIds ?? []) as unknown[]) {
      if (typeof message !== 'string' || !/^[a-f0-9]+$/.test(message)) return review('Invalid prior income source');
      if (!String(transaction.notes ?? '').includes('https://mail.google.com/mail/u/0/#all/' + message)) {
        return review('Prior income lacks source link');
      }
      for (const [key, value] of Object.entries(ledger.records ?? {})) {
        if ((key === message || ((value?.sourceIds ?? []) as { includes(value: unknown): boolean }).includes(message))
          && value?.transactionId !== transaction.id) return review('Prior message owned by another record');
      }
      for (const [key, value] of Object.entries(ledger.cashflows ?? {})) {
        if (key !== transaction.imported_id && (key === message
          || ((value?.sourceIds ?? []) as { includes(value: unknown): boolean }).includes(message))) {
          return review('Prior message owned by another cashflow');
        }
      }
      if (s.transactions.some(value => value.id !== transaction.id && (value.imported_id === 'gmail:' + message
        || String(value.notes ?? '').includes('https://mail.google.com/mail/u/0/#all/' + message)))) {
        return review('Prior message owned by another transaction');
      }
    }
    ids.add(transaction.id);
    sources.add(transaction.imported_id);
    dates.add(transaction.date);
  }
  const conflicts = s.transactions.filter(transaction => transaction.imported_id !== c.sourceId
    && transaction.account === c.account && transaction.amount === c.amount
    && Number.isFinite(Date.parse((transaction.date as string) + 'T00:00:00Z'))
    && Math.abs(Date.parse((transaction.date as string) + 'T00:00:00Z') - Date.parse(c.date + 'T00:00:00Z')) <= 4 * 86400000)
    .map(transaction => transaction.id).sort();
  if (!isDeepStrictEqual(conflicts, [...ids].sort())) return review('Statement income matches do not cover all conflicts');
  return valid();
}
