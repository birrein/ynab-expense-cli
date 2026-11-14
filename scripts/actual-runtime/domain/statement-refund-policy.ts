import assert from 'node:assert/strict';

export interface StatementRefundTransaction extends Record<string, unknown> {
  id: string;
  account: string;
  date: string;
  amount: number;
  payee: string | null;
  category: string | null;
  imported_id: string | null;
  notes?: string | null;
  cleared?: boolean;
  is_parent?: boolean;
  is_child?: boolean;
  transfer_id?: string | null;
  reconciled?: boolean;
  schedule?: unknown;
  subtransactions?: unknown[];
}

export interface StatementRefundOriginalRecord extends Record<string, unknown> {
  type: string;
  id: string;
  currency: string;
  account: string;
  date: string;
  amount: number;
  category: string | null;
  status: string;
  verifiedAt: unknown;
}

export interface StatementRefundCandidate extends Record<string, unknown> {
  statementRefund: boolean;
  currency: string;
  original: StatementRefundTransaction;
  originalRecord: StatementRefundOriginalRecord;
  refundDate: string;
  refundAmount: number;
  refundSource: string;
  statementId: string;
  evidence: string;
}

export interface StatementRefundSnapshot extends Record<string, unknown> {
  accounts: Array<Record<string, unknown> & { id: string; closed?: boolean; offbudget?: boolean }>;
  categories: Array<Record<string, unknown> & { id: string; hidden?: boolean; is_income?: boolean }>;
  payees: Array<Record<string, unknown> & { id: string; transfer_acct?: string | null }>;
  transactions: StatementRefundTransaction[];
  balances: Record<string, number>;
  rules: unknown[];
  schedules: unknown[];
}

export interface StatementRefundAudit extends Record<string, unknown> {
  status: string;
  candidate: StatementRefundCandidate;
  backup: string;
  id?: string;
}

export interface StatementRefundLedger extends Record<string, unknown> {
  statementRefunds?: Record<string, StatementRefundAudit>;
  cashflows?: Record<string, Record<string, unknown>>;
  records?: Record<string, unknown>;
}

export type StatementRefundAction =
  | { action: 'existing'; id: string }
  | { action: 'create'; amount: number; date: string; account: string; category: string; originalId: string; notes: string };

export type StatementRefundBudgets = Readonly<Record<string, { syncId: string }>>;

const canonical = (v: unknown): unknown => Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object'
  ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canonical((v as Record<string, unknown>)[k])])) : v;
const eq = (a: unknown, b: unknown, m?: string): void => assert.deepEqual(canonical(a), canonical(b), m);
const notes = (p: StatementRefundCandidate): string => `${p.evidence}\nhttps://drive.google.com/file/d/${p.statementId}/view\nsource=${p.refundSource}\nrefundOf=${p.original.id}`;
const isDate = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d\d-\d\d$/.test(s)
  && !Number.isNaN(Date.parse(s + 'T00:00:00Z'))
  && new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s;

function verifyCredit(p: StatementRefundCandidate, t: StatementRefundTransaction): void {
  assert(t && !t.is_parent && !t.is_child && !t.transfer_id && !t.reconciled && !t.schedule, 'Unexpected refund type');
  for (const [key, value] of Object.entries({ account: p.original.account, date: p.refundDate, amount: p.refundAmount,
    payee: p.original.payee, category: p.original.category, imported_id: p.refundSource, notes: notes(p), cleared: false })) {
    assert.equal(t[key], value, 'Refund mismatch: ' + key);
  }
}

export function classifyStatementRefund(
  p: StatementRefundCandidate,
  s: StatementRefundSnapshot,
  l: StatementRefundLedger,
  BUDGETS: StatementRefundBudgets,
): StatementRefundAction {
  eq(Object.keys(p).sort(), ['statementRefund', 'currency', 'original', 'originalRecord', 'refundDate', 'refundAmount', 'refundSource', 'statementId', 'evidence'].sort(), 'Unexpected candidate fields');
  assert.equal(p.statementRefund, true); assert(BUDGETS[p.currency], 'Unsupported currency');
  assert(/^bank:[A-Za-z0-9:_-]+$/.test(p.refundSource), 'Invalid bank source');
  assert(/^[A-Za-z0-9_-]{8,}$/.test(p.statementId), 'Invalid statement ID');
  assert(typeof p.evidence === 'string' && p.evidence.trim().length >= 30 && !/[\r\n]/.test(p.evidence), 'Evidence required');
  const t = p.original, r = p.originalRecord;
  assert(t?.id && t.account && isDate(t.date) && Number.isSafeInteger(t.amount) && t.amount < 0 && t.payee && t.category && /^bank:/.test(t.imported_id!) && !t.is_parent && !t.is_child && !t.transfer_id && !t.reconciled && !t.schedule && !t.subtransactions?.length, 'Original must be a simple eligible expense');
  assert(isDate(p.refundDate) && p.refundDate >= t.date, 'Invalid refund date'); assert(Number.isSafeInteger(p.refundAmount) && p.refundAmount > 0 && p.refundAmount <= -t.amount, 'Invalid refund amount'); assert.notEqual(t.imported_id, p.refundSource);
  assert(s.accounts.some(a => a.id === t.account && !a.closed && !a.offbudget), 'Account missing'); assert(s.categories.some(c => c.id === t.category && !c.hidden && !c.is_income), 'Category missing'); assert(s.payees.some(v => v.id === t.payee && !v.transfer_acct), 'Payee missing');
  assert(r?.type === 'expense' && r.id === t.id && r.currency === p.currency && r.account === t.account && r.date === t.date && r.amount === t.amount && r.category === t.category && r.status === 'registered' && r.verifiedAt, 'Original ledger mismatch'); eq(l.cashflows?.[t.imported_id!], r, 'Original ledger changed');
  const originals = s.transactions.filter(x => x.id === t.id); assert.equal(originals.length, 1); eq(originals[0], t, 'Original changed');
  const audit = l.statementRefunds?.[p.refundSource];
  if (audit) { assert.equal(audit.status, 'registered', 'Pending refund requires investigation'); eq(audit.candidate, p, 'Refund audit conflict'); const matches = s.transactions.filter(x => x.imported_id === p.refundSource); assert.equal(matches.length, 1, 'Audited refund source missing or duplicated'); assert.equal(matches[0].id, audit.id); verifyCredit(p, matches[0]); return { action: 'existing', id: audit.id! }; }
  assert(!l.records?.[p.refundSource] && !l.cashflows?.[p.refundSource], 'Refund source already exists in ledger'); assert(!s.transactions.some(x => x.imported_id === p.refundSource), 'Refund source already exists');
  const prior = s.transactions.filter(x => x.notes?.split('\n').includes(`refundOf=${t.id}`)); assert(prior.every(x => x.account === t.account && x.category === t.category && x.amount > 0), 'Conflicting prior refund'); assert(prior.reduce((n, x) => n + x.amount, 0) + p.refundAmount <= -t.amount, 'Refund exceeds original');
  const days = (a: string, b: string): number => Math.abs(Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / 86400000;
  assert(!s.transactions.some(x => x.account === t.account && x.amount === p.refundAmount && isDate(x.date) && days(x.date, p.refundDate) <= 4), 'Nearby matching credit requires investigation');
  return { action: 'create', amount: p.refundAmount, date: p.refundDate, account: t.account, category: t.category, originalId: t.id, notes: notes(p) };
}

export { canonical as canonicalStatementRefundValue, eq as equalStatementRefundValues, notes as statementRefundNotes, verifyCredit as verifyStatementRefundCredit };
