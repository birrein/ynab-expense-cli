import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { BUDGETS } from '../../actual-daily-policy.mjs';

export interface MarketplaceSaleTransferCandidate extends Record<string, unknown> {
  marketplaceSaleTransfer: boolean; currency: string; oldTransaction: MarketplaceSaleTransferTransaction;
  originAccount: string; settlementDate: string; incomeCategory: string; incomePayee: string;
  settlementSource: string; transferSource: string; saleMessageId: string; transferMessageId: string;
  walletStatementId: string; bankStatementId: string; paymentReference: string; evidence: string;
}
export interface MarketplaceSaleTransferTransaction extends Record<string, unknown> {
  id: string; account: string; date: string; amount: number; notes?: string | null; imported_id?: string | null;
  payee?: string | null; category?: string | null; transfer_id?: string | null; is_parent?: boolean;
  is_child?: boolean; parent_id?: string | null; subtransactions?: unknown[]; reconciled?: boolean;
  schedule?: unknown; starting_balance_flag?: boolean; tombstone?: boolean;
}
export interface MarketplaceSaleTransferSnapshot extends Record<string, unknown> {
  accounts: Array<Record<string, unknown> & { id: string; closed?: boolean; offbudget?: boolean }>;
  categories: Array<Record<string, unknown> & { id: string; is_income?: boolean; hidden?: boolean }>;
  payees: Array<Record<string, unknown> & { id: string; transfer_acct?: string }>;
  transactions: MarketplaceSaleTransferTransaction[]; balances: Record<string, unknown>; rules: unknown[]; schedules: unknown[];
}
export interface MarketplaceSaleTransferLedger extends Record<string, unknown> {
  marketplaceSaleTransfers?: Record<string, MarketplaceSaleTransferAudit | undefined>;
  records?: Record<string, Record<string, unknown> | undefined>;
  cashflows?: Record<string, Record<string, unknown> | undefined>;
}
export interface MarketplaceSaleTransferAudit extends Record<string, unknown> {
  status?: string; candidate?: MarketplaceSaleTransferCandidate; backup?: string; verifiedAt?: string;
  incomeId?: string; legId?: string | null;
}
export interface MarketplaceSaleTransferResult extends Record<string, unknown> {
  action: 'reconcile' | 'existing'; id: string; incomeAmount: number; transferPayee: string; destinationPayee: string;
  incomeId?: string; legId?: string | null;
}

const canonical = (v: unknown): unknown => Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object'
  ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canonical((v as Record<string, unknown>)[k])])) : v;
const equal = (a: unknown, b: unknown, message?: string): void => assert.deepEqual(canonical(a), canonical(b), message);
export const equalMarketplaceSaleTransferValues = equal;
const dateOK = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v)
  && Number.isFinite(Date.parse(v + 'T00:00:00Z')) && new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v;
const days = (a: string, b: string): number => Math.abs(Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / 86400000;

export function marketplaceSourceConflict(candidate: unknown, ledger: MarketplaceSaleTransferLedger): boolean {
  const encoded = JSON.stringify(candidate) as string;
  return Object.values(ledger.marketplaceSaleTransfers ?? {}).some(a => ['pending', 'complete'].includes(a?.status ?? '')
    && a?.candidate && [a.candidate.settlementSource, a.candidate.transferSource,
      a.candidate.saleMessageId, a.candidate.transferMessageId].some(id => typeof id === 'string' && id && encoded.includes(id)));
}
export function marketplaceSaleTransferPlanHash(candidate: unknown, snapshot: unknown, action: unknown): string {
  return createHash('sha256').update(JSON.stringify(canonical({ p: candidate, s: snapshot, a: action }))).digest('hex');
}
export function marketplaceSaleTransferNotes(p: MarketplaceSaleTransferCandidate): string {
  return `${p.oldTransaction.notes}\nhttps://mail.google.com/mail/u/0/#all/${p.transferMessageId}`
    + `\nhttps://drive.google.com/file/d/${p.bankStatementId}/view`
    + `\nhttps://drive.google.com/file/d/${p.walletStatementId}/view\nsource=${p.transferSource}`;
}
export function marketplaceSaleIncomeNotes(p: MarketplaceSaleTransferCandidate): string {
  return `${p.evidence}\nhttps://mail.google.com/mail/u/0/#all/${p.saleMessageId}`
    + `\nhttps://drive.google.com/file/d/${p.walletStatementId}/view`
    + `\npaymentReference=${p.paymentReference}\nsource=${p.settlementSource}`;
}
export function verifyMarketplaceSaleTransfer(p: MarketplaceSaleTransferCandidate, s: MarketplaceSaleTransferSnapshot,
  audit: Pick<MarketplaceSaleTransferAudit, 'incomeId' | 'legId'>, action: Pick<MarketplaceSaleTransferResult, 'transferPayee' | 'destinationPayee'>): { t: MarketplaceSaleTransferTransaction; leg: MarketplaceSaleTransferTransaction; income: MarketplaceSaleTransferTransaction } {
  const t = s.transactions.find(x => x.id === p.oldTransaction.id);
  const leg = s.transactions.find(x => x.id === audit.legId);
  const income = s.transactions.find(x => x.id === audit.incomeId);
  assert(t && leg && income, 'Missing converted movements');
  for (const x of [leg, income]) assert(!x.is_parent && !x.is_child && !x.parent_id && !x.subtransactions?.length
    && !x.reconciled && !x.schedule && !x.starting_balance_flag && !x.tombstone, 'Unexpected movement structure');
  assert(!income.transfer_id, 'Income must not be a transfer');
  equal(t, { ...p.oldTransaction, payee: action.transferPayee, category: null,
    notes: marketplaceSaleTransferNotes(p), transfer_id: leg.id }, 'Converted credit differs');
  for (const [k, v] of Object.entries({ account: p.originAccount, date: p.oldTransaction.date, amount: -p.oldTransaction.amount,
    payee: action.destinationPayee, category: null, transfer_id: t.id,
    imported_id: null, notes: marketplaceSaleTransferNotes(p) })) assert.equal(leg[k] ?? null, v, 'Transfer leg differs: ' + k);
  for (const [k, v] of Object.entries({ account: p.originAccount, date: p.settlementDate, amount: p.oldTransaction.amount,
    payee: p.incomePayee, category: p.incomeCategory, imported_id: p.settlementSource,
    notes: marketplaceSaleIncomeNotes(p), cleared: false })) assert.equal(income[k] ?? null, v, 'Income differs: ' + k);
  return { t, leg, income };
}
export function classifyMarketplaceSaleTransfer(p: MarketplaceSaleTransferCandidate, s: MarketplaceSaleTransferSnapshot,
  l: MarketplaceSaleTransferLedger): MarketplaceSaleTransferResult {
  equal(Object.keys(p).sort(), ['marketplaceSaleTransfer', 'currency', 'oldTransaction', 'originAccount', 'settlementDate',
    'incomeCategory', 'incomePayee', 'settlementSource', 'transferSource', 'saleMessageId', 'transferMessageId',
    'walletStatementId', 'bankStatementId', 'paymentReference', 'evidence'].sort(), 'Unexpected candidate fields');
  assert.equal(p.marketplaceSaleTransfer, true); assert((BUDGETS as Record<string, unknown>)[p.currency], 'Invalid currency'); const t = p.oldTransaction;
  assert(t?.id && t.account && p.originAccount && p.originAccount !== t.account && Number.isSafeInteger(t.amount)
    && t.amount > 0 && dateOK(t.date) && dateOK(p.settlementDate) && p.settlementDate <= t.date, 'Invalid accounts, date or amount');
  assert(!t.transfer_id && !t.is_parent && !t.is_child && !t.parent_id && !t.subtransactions?.length && !t.reconciled
    && !t.schedule && !t.starting_balance_flag && !t.tombstone, 'Not a simple standalone credit');
  assert(typeof t.notes === 'string' && t.notes.trim(), 'Historical note required');
  for (const k of ['settlementSource', 'transferSource'] as const) assert(typeof p[k] === 'string'
    && /^bank:[A-Za-z0-9:_-]+$/.test(p[k]), 'Invalid ' + k);
  assert.notEqual(p.settlementSource, p.transferSource);
  for (const k of ['saleMessageId', 'transferMessageId'] as const) assert(/^[a-f0-9]{16}$/.test(p[k]), 'Invalid ' + k);
  assert.notEqual(p.saleMessageId, p.transferMessageId);
  for (const k of ['walletStatementId', 'bankStatementId', 'paymentReference'] as const) assert(typeof p[k] === 'string'
    && /^[A-Za-z0-9_-]{8,}$/.test(p[k]), 'Invalid ' + k);
  assert.notEqual(p.walletStatementId, p.bankStatementId);
  assert(typeof p.evidence==='string'&&p.evidence.trim().length>=30&&!/[\r\n]/.test(p.evidence));
  for (const id of [p.originAccount, t.account]) assert(s.accounts.some(x => x.id === id && !x.closed && !x.offbudget), 'Account unavailable');
  assert(s.categories.some(x => x.id === p.incomeCategory && x.is_income && !x.hidden), 'Income category unavailable');
  assert(s.payees.some(x => x.id === p.incomePayee && !x.transfer_acct), 'Income payee unavailable');
  const op = s.payees.filter(x => x.transfer_acct === p.originAccount), dp = s.payees.filter(x => x.transfer_acct === t.account);
  assert.equal(op.length, 1); assert.equal(dp.length, 1);
  const audit = l.marketplaceSaleTransfers?.[t.id];
  if (audit) { assert.equal(audit.status, 'complete', 'Pending operation requires investigation');
    equal(audit.candidate, p, 'Audit candidate conflict'); assert(audit.backup && audit.verifiedAt && audit.incomeId && audit.legId, 'Incomplete audit'); }
  const ids = [p.settlementSource, p.transferSource, p.saleMessageId, p.transferMessageId];
  assert(![p.settlementSource, p.saleMessageId].some(id => t.imported_id === id || t.imported_id === `gmail:${id}`
    || String(t.notes ?? '').includes(id)), 'Historical credit already claims sale source');
  for (const [group, map] of Object.entries(l)) { if (group === 'marketplaceSaleTransfers' || !map || typeof map !== 'object' || Array.isArray(map)) continue;
    for (const [key, value] of Object.entries(map as Record<string, { status?: string; candidate?: unknown } | undefined>)) {
      if (value?.status !== 'pending') continue; const serialized = JSON.stringify(value.candidate ?? {});
      assert(key !== t.id && ![t.id, ...ids].some(id => serialized.includes(id)), 'Conflicting pending audit'); } }
  for (const [key, value] of Object.entries(l.records ?? {})) assert(!ids.some(id => key === id
    || ((value?.sourceIds ?? []) as unknown[]).includes(id)) && value?.transactionId !== t.id, 'Record source conflict');
  for (const [key, value] of Object.entries(l.cashflows ?? {})) assert(!ids.some(id => key === id
    || ((value?.sourceIds ?? []) as unknown[]).includes(id)) && value?.id !== t.id
    && value?.counterpartId !== t.id, 'Cashflow source conflict');
  for (const [key, value] of Object.entries(l.marketplaceSaleTransfers ?? {})) if (key !== t.id)
    assert(!ids.some(id => JSON.stringify(value).includes(id)), 'Conflicting sale audit');
  for (const x of s.transactions) { if ([t.id, audit?.incomeId, audit?.legId].includes(x.id)) continue;
    assert(!ids.some(id => x.imported_id === id || x.imported_id === `gmail:${id}` || String(x.notes ?? '').includes(id)), 'Transaction source conflict');
    assert(!(dateOK(x.date) && ((x.account === p.originAccount && ((x.amount === t.amount && days(x.date, p.settlementDate) <= 4)
      || (x.amount === -t.amount && days(x.date, t.date) <= 4)) || (x.account === t.account && x.amount === t.amount
      && days(x.date, t.date) <= 4)))), 'Nearby duplicate requires review'); }
  const matches = s.transactions.filter(x => x.id === t.id); assert.equal(matches.length, 1);
  const action: MarketplaceSaleTransferResult = { action: audit ? 'existing' : 'reconcile', id: t.id,
    incomeAmount: t.amount, transferPayee: op[0].id, destinationPayee: dp[0].id };
  if (audit) { verifyMarketplaceSaleTransfer(p, s, audit, action); return { ...action, incomeId: audit.incomeId, legId: audit.legId }; }
  equal(matches[0], t, 'Historical credit changed'); return action;
}
