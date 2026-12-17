export interface CashflowClassificationCandidate extends Record<string, unknown> {
  type: unknown;
  currency: unknown;
  account: unknown;
  destination?: unknown;
  date: unknown;
  amount: unknown;
  sourceId: unknown;
  sourceIds: unknown;
  driveFileIds?: unknown;
  evidence: unknown;
  counterpartyEvidence?: unknown;
  category?: unknown;
  categoryReason?: unknown;
  payeeName?: unknown;
  notes: unknown;
  distinctTransfer?: unknown;
  distinctStatementTransfer?: unknown;
  distinctStatementExpense?: unknown;
  distinctGmailStatementExpense?: unknown;
  distinctStatementRows?: unknown;
  distinctLegacyStatementExpense?: unknown;
  distinctAnnotatedLegacyRows?: unknown;
  distinctVerifiedStatementMatches?: unknown;
  distinctSameDayStatementExpense?: unknown;
  distinctIdenticalStatementRows?: unknown;
  distinctLegacyLineMatch?: unknown;
  distinctVerifiedLinePayment?: unknown;
  distinctSameOriginTransfer?: unknown;
  distinctVerifiedStatementIncome?: unknown;
}

interface CashflowClassificationAccount extends Record<string, unknown> {
  id: unknown;
  closed?: unknown;
  offbudget?: unknown;
}

interface CashflowClassificationCategory extends Record<string, unknown> {
  id: unknown;
  is_income?: unknown;
  hidden?: unknown;
}

interface CashflowClassificationPayee extends Record<string, unknown> {
  id: unknown;
  name?: unknown;
  transfer_acct?: unknown;
}

export interface CashflowClassificationSnapshot extends Record<string, unknown> {
  accounts: CashflowClassificationAccount[];
  categories: CashflowClassificationCategory[];
  payees: CashflowClassificationPayee[];
}

interface MarketplaceSaleAudit extends Record<string, unknown> {
  status?: unknown;
  candidate?: unknown;
}

export interface CashflowClassificationLedger extends Record<string, unknown> {
  marketplaceSaleTransfers?: Record<string, MarketplaceSaleAudit | null | undefined>;
}

export type CashflowClassificationValidation =
  | { ok: false; action: { action: 'review'; reason: string } }
  | {
      ok: true;
      payeeAction: 'existing' | 'create' | undefined;
      isActiveAccount(id: unknown): boolean;
    };

const review = (reason: string): CashflowClassificationValidation => ({
  ok: false,
  action: { action: 'review', reason },
});

export function normalizeCashflowPayee(name: string): string {
  return name.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('en-US');
}

export function validateCashflowCandidate(
  candidate: unknown,
  snapshot: unknown,
  ledger: unknown,
): CashflowClassificationValidation {
  const c = candidate as CashflowClassificationCandidate;
  const s = snapshot as CashflowClassificationSnapshot;
  const l = ledger as CashflowClassificationLedger;
  const keys = new Set([
    'cashflow', 'type', 'currency', 'account', 'destination', 'date', 'amount', 'sourceId', 'sourceIds',
    'driveFileIds', 'evidence', 'counterpartyEvidence', 'category', 'categoryReason', 'payeeName', 'notes',
    'distinctTransfer', 'distinctStatementTransfer', 'distinctStatementExpense', 'distinctGmailStatementExpense',
    'distinctStatementRows', 'distinctLegacyStatementExpense', 'distinctAnnotatedLegacyRows',
    'distinctVerifiedStatementMatches', 'distinctSameDayStatementExpense', 'distinctIdenticalStatementRows',
    'distinctLegacyLineMatch', 'distinctVerifiedLinePayment', 'distinctSameOriginTransfer',
    'distinctVerifiedStatementIncome',
  ]);
  if (Object.keys(c).some(key => !keys.has(key))) return review('Mixed or unknown fields');
  for (const key of ['type', 'currency', 'account', 'date', 'sourceId', 'evidence', 'notes'] as const) {
    if (typeof c[key] !== 'string' || !(c[key] as string).trim()) return review('Missing ' + key);
  }
  if (Object.hasOwn(c, 'driveFileIds') && !Array.isArray(c.driveFileIds)) return review('Invalid identity or source');

  if (!['CLP', 'USD'].includes(c.currency as string)
    || !/^\d{4}-\d\d-\d\d$/.test(c.date as string)
    || !/^bank:[A-Za-z0-9:_-]+$/.test(c.sourceId as string)
    || !Number.isSafeInteger(c.amount)
    || !Array.isArray(c.sourceIds)
    || !(c.sourceIds as unknown[]).every((id: unknown) => typeof id === 'string' && /^[a-f0-9]+$/.test(id))
    || new Set(c.sourceIds as unknown[]).size !== (c.sourceIds as unknown[]).length
    || !Array.isArray(c.driveFileIds ?? [])
    || !((c.driveFileIds ?? []) as unknown[]).every((id: unknown) => typeof id === 'string' && /^[A-Za-z0-9_-]+$/.test(id))
    || new Set((c.driveFileIds ?? []) as unknown[]).size !== ((c.driveFileIds ?? []) as unknown[]).length
    || (c.sourceIds as unknown[]).length + ((c.driveFileIds ?? []) as unknown[]).length === 0) {
    return review('Invalid identity or source');
  }

  for (const audit of Object.values(l.marketplaceSaleTransfers ?? {})) {
    const saleCandidate = audit?.candidate;
    if (!saleCandidate || !['pending', 'complete'].includes(audit.status as string)) continue;
    const sale = saleCandidate as Record<string, unknown>;
    const claimed = [sale.settlementSource, sale.transferSource, sale.saleMessageId, sale.transferMessageId];
    if ([c.sourceId, ...(c.sourceIds as unknown[])].some(id => claimed.includes(id))) {
      return review('Source reserved by marketplace sale transfer');
    }
  }

  const isActiveAccount = (id: unknown): boolean =>
    s.accounts.some(account => account.id === id && !account.closed && !account.offbudget);
  if (!isActiveAccount(c.account)) return review('Origin account unavailable');
  if (c.type === 'transfer') {
    if ((c.amount as number) >= 0 || !c.destination || c.destination === c.account || !isActiveAccount(c.destination)
      || !c.counterpartyEvidence
      || !s.payees.some(payee => payee.transfer_acct === c.destination)
      || !s.payees.some(payee => payee.transfer_acct === c.account)) {
      return review('Transfer accounts or evidence invalid');
    }
  } else if (c.type === 'income') {
    if ((c.amount as number) <= 0 || !c.payeeName
      || !s.categories.some(category => category.id === c.category && category.is_income && !category.hidden)) {
      return review('Income category or amount invalid');
    }
  } else if (c.type === 'expense') {
    if ((c.amount as number) >= 0 || !c.payeeName
      || (c.category == null
        ? typeof c.categoryReason !== 'string' || !c.categoryReason.trim()
        : !s.categories.some(category => category.id === c.category && !category.is_income && !category.hidden))) {
      return review('Expense category or amount invalid');
    }
  } else {
    return review('Unsupported cashflow type');
  }

  let payeeAction: 'existing' | 'create' | undefined;
  if (c.type !== 'transfer') {
    if (typeof c.payeeName !== 'string' || c.payeeName !== c.payeeName.trim()
      || /[\u0000-\u001f\u007f]/u.test(c.payeeName)) {
      return review('Invalid payee name');
    }
    const matches = s.payees.filter(payee => typeof payee.name === 'string'
      && normalizeCashflowPayee(payee.name) === normalizeCashflowPayee(c.payeeName as string));
    if (matches.length > 1 || (matches.length === 1 && (matches[0].name !== c.payeeName || matches[0].transfer_acct))) {
      return review('Ambiguous payee name');
    }
    payeeAction = matches.length ? 'existing' : 'create';
  }

  if ([
    c.distinctTransfer, c.distinctStatementTransfer, c.distinctStatementExpense, c.distinctGmailStatementExpense,
    c.distinctStatementRows, c.distinctLegacyStatementExpense, c.distinctAnnotatedLegacyRows,
    c.distinctVerifiedStatementMatches, c.distinctSameDayStatementExpense, c.distinctIdenticalStatementRows,
    c.distinctLegacyLineMatch, c.distinctVerifiedLinePayment, c.distinctSameOriginTransfer,
    c.distinctVerifiedStatementIncome,
  ].filter(Boolean).length > 1) return review('Mixed distinct evidence');

  return { ok: true, payeeAction, isActiveAccount };
}
