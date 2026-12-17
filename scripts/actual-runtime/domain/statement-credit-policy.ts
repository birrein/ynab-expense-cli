import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

export interface StatementCreditCandidate extends Record<string, unknown> {
  statementCredit: boolean;
  currency: string;
  account: string;
  payee: string;
  date: string;
  amount: number;
  sourceId: string;
  statementId: string;
  description: string;
  categoryReason: string;
  evidence: string;
}

export interface StatementCreditResolution extends Record<string, unknown> {
  statementCreditResolution: boolean;
  currency: string;
  sourceId: string;
  oldTransaction: StatementCreditTransaction;
  category: string;
  nature: 'rebate' | 'income';
  evidence: string;
  oldText: string;
  newText: string;
}

export interface StatementCreditTransaction extends Record<string, unknown> {
  id: string;
  account: string;
  date: string;
  amount: number;
  payee: string | null;
  category: string | null;
  imported_id: string | null;
  notes: string | null;
  cleared: boolean;
  is_parent?: boolean;
  is_child?: boolean;
  transfer_id?: string | null;
  reconciled?: boolean;
  schedule?: unknown;
  tombstone?: unknown;
  subtransactions?: unknown[];
}

export interface StatementCreditWidgetCondition extends Record<string, unknown> {
  field: string;
  op: string;
  value: unknown;
}

export interface StatementCreditWidget extends Record<string, unknown> {
  id: string;
  type: string;
  meta: { conditionsOp?: string; conditions?: StatementCreditWidgetCondition[]; [key: string]: unknown } | null;
}

export interface StatementCreditSnapshot {
  accounts: Array<{ id: string; closed?: boolean; offbudget?: boolean; [key: string]: unknown }>;
  payees: Array<{ id: string; transfer_acct?: string | null; [key: string]: unknown }>;
  categories: Array<{ id: string; hidden?: boolean; is_income?: boolean; [key: string]: unknown }>;
  transactions: StatementCreditTransaction[];
  balances: Record<string, number>;
  [key: string]: unknown;
}

export interface StatementCreditAudit {
  status: string;
  stage?: string;
  candidate: StatementCreditCandidate | StatementCreditResolution;
  backup: string;
  widgetIds?: string[];
  id?: string;
  [key: string]: unknown;
}

export interface StatementCreditLedger {
  statementCredits?: Record<string, StatementCreditAudit>;
  statementCreditResolutions?: Record<string, StatementCreditAudit>;
  cashflows?: Record<string, {
    type?: string;
    id?: string;
    currency?: string;
    account?: string;
    date?: string;
    amount?: number;
    category?: string | null;
    categoryReason?: string | null;
    status?: string;
    verifiedAt?: unknown;
    backup?: string;
    [key: string]: unknown;
  }>;
  [key: string]: unknown;
}

export type StatementCreditAction = { action: 'create'; category: null; label: string; widgetIds: string[] };
export type StatementCreditResolutionAction =
  | { action: 'existing'; id: string }
  | { action: 'resolve'; id: string; category: string; nature: 'rebate' | 'income'; widgetIds: string[] };

const canonical = (v: unknown): unknown => Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object'
  ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canonical((v as Record<string, unknown>)[k])])) : v;
const equal = (a: unknown, b: unknown, message?: string): void => assert.deepEqual(canonical(a), canonical(b), message);
const dateOK = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s)
  && Number.isFinite(Date.parse(`${s}T00:00:00Z`))
  && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const textOK = (s: unknown, min: number): s is string => typeof s === 'string' && s.trim().length >= min && !/[\r\n]/.test(s);

export function pendingStatementCreditConflict(ledger: StatementCreditLedger): boolean {
  return [ledger.statementCredits, ledger.statementCreditResolutions].some(group =>
    Object.values(group ?? {}).some(x => x?.status === 'pending'));
}

export function reservedStatementCreditConflict(candidate: unknown, ledger: StatementCreditLedger): boolean {
  const serialized = JSON.stringify(candidate);
  return Object.entries(ledger.statementCredits ?? {}).some(([source, audit]) =>
    serialized.includes(source) || (audit?.id && serialized.includes(audit.id)));
}

const marker = (p: StatementCreditCandidate): string => `source=${p.sourceId}`;
const notes = (p: StatementCreditCandidate): string => `${p.description}\nCategoría pendiente: ${p.categoryReason}\nhttps://drive.google.com/file/d/${p.statementId}/view\n${marker(p)}`;
const exclusion = (p: StatementCreditCandidate): StatementCreditWidgetCondition => ({ field: 'notes', op: 'doesNotContain', value: marker(p) });
const filteredWidget = (w: StatementCreditWidget, p: StatementCreditCandidate): StatementCreditWidget => ({ ...w, meta: { ...w.meta, conditionsOp: 'and',
  conditions: [...(w.meta?.conditions ?? []), exclusion(p)] } });
export const statementCreditHash = (value: unknown): string => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');

export function verifyStatementCredit(p: StatementCreditCandidate, t: StatementCreditTransaction): void {
  assert(t && !t.is_parent && !t.is_child && !t.transfer_id && !t.reconciled && !t.schedule
    && !t.tombstone && !t.subtransactions?.length, 'Unexpected credit structure');
  for (const [key, value] of Object.entries({ account: p.account, payee: p.payee, date: p.date,
    amount: p.amount, category: null, imported_id: p.sourceId, notes: notes(p), cleared: false })) {
    assert.equal(t[key] ?? null, value, `Credit field changed: ${key}`);
  }
}

export function verifyStatementCreditWidgetExclusions(p: StatementCreditCandidate, widgets: StatementCreditWidget[], ids: string[]): void {
  for (const id of ids) {
    const w = widgets.find(x => x.id === id);
    assert(w && w.meta?.conditionsOp === 'and', 'Protected widget unavailable');
    assert.equal((w.meta.conditions ?? []).filter(c => JSON.stringify(c) === JSON.stringify(exclusion(p))).length, 1,
      'Credit widget exclusion missing or duplicated');
  }
}

export function statementCreditResolutionNotes(p: StatementCreditResolution): string {
  assert(textOK(p.oldText, 1) && textOK(p.newText, 1), 'Invalid note text');
  assert(!/https?:|source=|refundOf=|#/i.test(p.oldText + p.newText), 'Protected provenance');
  const n = p.oldTransaction.notes as string, i = typeof n === 'string' ? n.indexOf(p.oldText) : -1;
  assert(i >= 0 && i === n.lastIndexOf(p.oldText), 'Expected note text must occur once');
  return (n as string).slice(0, i) + p.newText + (n as string).slice(i + p.oldText.length);
}

export function resolvedStatementCreditTransaction(p: StatementCreditResolution): StatementCreditTransaction {
  return { ...p.oldTransaction, category: p.category, notes: statementCreditResolutionNotes(p) };
}

export function classifyStatementCredit(
  p: StatementCreditCandidate,
  s: StatementCreditSnapshot,
  ledger: StatementCreditLedger,
  widgets: StatementCreditWidget[],
  BUDGETS: Readonly<Record<string, unknown>>,
): StatementCreditAction {
  equal(Object.keys(p).sort(), ['statementCredit', 'currency', 'account', 'payee', 'date',
    'amount', 'sourceId', 'statementId', 'description', 'categoryReason', 'evidence'].sort(), 'Unexpected fields');
  assert.equal(p.statementCredit, true);
  assert(BUDGETS[p.currency], 'Unsupported currency');
  assert(/^bank:[A-Za-z0-9:-]+$/.test(p.sourceId), 'Invalid source');
  assert(/^[A-Za-z0-9_-]{8,}$/.test(p.statementId), 'Invalid statement');
  assert(dateOK(p.date) && p.date <= new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago',
    year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()), 'Invalid date');
  assert(Number.isSafeInteger(p.amount) && p.amount > 0, 'Invalid amount');
  assert(textOK(p.description, 10) && textOK(p.categoryReason, 10) && textOK(p.evidence, 30), 'Incomplete evidence');
  assert(!/https?:|source=|refundOf=|#/i.test(`${p.description} ${p.categoryReason} ${p.evidence}`), 'Protected metadata');
  assert(s.accounts.some(a => a.id === p.account && !a.closed && !a.offbudget), 'Account unavailable');
  assert(s.payees.some(x => x.id === p.payee && !x.transfer_acct), 'Payee unavailable');
  assert(Array.isArray(widgets) && new Set(widgets.map(x => x.id)).size === widgets.length, 'Invalid dashboard');
  const targets = widgets.filter(w => w.type === 'cash-flow-card' || (w.type === 'summary-card'
    && (w.meta?.conditions ?? []).some(c => c.field === 'amount' && ['gt', 'gte'].includes(c.op)
      && Number.isFinite(c.value) && (c.value as number) <= 0)));
  for (const w of targets) assert(!w.meta?.conditions?.length || !w.meta.conditionsOp
    || w.meta.conditionsOp === 'and', 'Unsupported dashboard conditions');
  assert(!pendingStatementCreditConflict(ledger), 'Pending credit requires investigation');
  assert(!JSON.stringify(ledger).includes(p.sourceId), 'Ledger source conflict');
  const day = (s: string): number => Date.parse(`${s}T00:00:00Z`) / 86400000;
  for (const t of s.transactions) {
    assert(t.imported_id !== p.sourceId && !String(t.notes ?? '').includes(p.sourceId), 'Transaction source conflict');
    assert(!(t.account === p.account && t.amount === p.amount && dateOK(t.date)
      && Math.abs(day(t.date) - day(p.date)) <= 4), 'Nearby credit requires investigation');
  }
  return { action: 'create', category: null, label: 'Actual/Review', widgetIds: targets.map(w => w.id).sort() };
}

export { filteredWidget as filterStatementCreditWidget, notes as statementCreditNotes, exclusion as statementCreditExclusion, equal as equalStatementCreditValues };
export { textOK as statementCreditTextOK };
