import assert from 'node:assert/strict';

export interface CashflowCategoryCandidate {
  cashflowCategoryResolution: unknown;
  currency: string;
  evidence: unknown;
  newText: unknown;
  oldText: unknown;
  oldTransaction: CashflowCategoryTransaction;
  sourceId: string;
  category: string;
  [key: string]: unknown;
}

export interface CashflowCategoryTransaction extends Record<string, unknown> {
  id: string;
  account: string;
  date: string;
  amount: number;
  imported_id: string;
  category: string | null;
  notes: string;
}

export interface CashflowCategorySnapshot {
  accounts: Array<{ id: string; closed?: boolean; offbudget?: boolean }>;
  categories: Array<{ id: string; hidden?: boolean; is_income?: boolean }>;
  transactions: CashflowCategoryTransaction[];
  [key: string]: unknown;
}

export interface CashflowCategoryLedger {
  cashflows?: Record<string, {
    id: string;
    type: string;
    currency: string;
    account: string;
    date: string;
    amount: number;
    category: string | null;
    status: string;
    verifiedAt?: unknown;
    [key: string]: unknown;
  }>;
  cashflowCategoryResolutions?: Record<string, { candidate: CashflowCategoryCandidate; backup: string; [key: string]: unknown }>;
  [key: string]: unknown;
}

export type CashflowCategoryAction =
  | { action: 'existing'; id: string }
  | { action: 'resolve'; id: string; newNotes: string; category: string };

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical((value as Record<string, unknown>)[key])]));
  }
  return value;
}

export function equalCashflowCategoryValues(actual: unknown, expected: unknown, message?: string): void {
  assert.deepEqual(canonical(actual), canonical(expected), message);
}

export function cashflowCategoryNotes(p: CashflowCategoryCandidate): string {
  const t = p.oldTransaction.notes;
  assert(typeof t==='string'&&typeof p.oldText==='string'&&p.oldText&&typeof p.newText==='string'&&p.newText);
  assert(!/https?:|source=|refundOf=|#/.test(p.oldText+' '+p.newText), 'Protected provenance or tag');
  const i = t.indexOf(p.oldText);
  assert(i >= 0 && i === t.lastIndexOf(p.oldText), 'Old note text must appear once');
  return t.slice(0, i) + p.newText + t.slice(i + p.oldText.length);
}

export function resolvedCashflowCategoryTransaction(candidate: CashflowCategoryCandidate): CashflowCategoryTransaction {
  return { ...candidate.oldTransaction, category: candidate.category, notes: cashflowCategoryNotes(candidate) };
}

export function classifyCashflowCategory(
  candidate: CashflowCategoryCandidate,
  snapshot: CashflowCategorySnapshot,
  ledger: CashflowCategoryLedger,
  supportedCurrencies: readonly string[],
): CashflowCategoryAction {
  const p = candidate;
  const s = snapshot;
  const l = ledger;
  equalCashflowCategoryValues(
    Object.keys(p).sort(),
    ['cashflowCategoryResolution', 'currency', 'evidence', 'newText', 'oldText', 'oldTransaction', 'sourceId', 'category'].sort(),
  );
  assert.equal(p.cashflowCategoryResolution, true);
  assert(supportedCurrencies.includes(p.currency));
  assert(typeof p.evidence==='string'&&p.evidence.trim().length>=30);

  const t = p.oldTransaction as CashflowCategoryTransaction & { subtransactions?: { length?: number } };
  assert(t&&t.id&&t.account&&t.date&&t.amount<0&&t.imported_id===p.sourceId&&t.category===null&&!t.is_parent&&!t.is_child&&!t.transfer_id&&!t.reconciled&&!t.schedule&&!t.subtransactions?.length);
  cashflowCategoryNotes(p);
  assert(s.accounts.some(a=>a.id===t.account&&!a.closed&&!a.offbudget));
  assert(s.categories.some(c=>c.id===p.category&&!c.hidden&&!c.is_income));

  const rec = l.cashflows?.[p.sourceId];
  assert(rec&&rec.id===t.id&&rec.type==='expense'&&rec.currency===p.currency&&rec.account===t.account&&rec.date===t.date&&rec.amount===t.amount&&rec.verifiedAt&&rec.status!=='superseded-duplicate','Ledger mismatch');

  const found = s.transactions.filter(x => x.id === t.id);
  assert.equal(found.length, 1);
  const audit = l.cashflowCategoryResolutions?.[t.id];
  if (audit) {
    equalCashflowCategoryValues(audit.candidate, p, 'Audit conflict');
    equalCashflowCategoryValues(found[0], resolvedCashflowCategoryTransaction(p), 'Resolved transaction differs');
    return { action: 'existing', id: t.id };
  }

  assert.equal(rec.category, null);
  assert.equal(rec.status, 'review');
  equalCashflowCategoryValues(found[0], t, 'Identity mismatch or unverified previous write');
  return {
    action: 'resolve',
    id: t.id,
    newNotes: cashflowCategoryNotes(p),
    category: p.category,
  };
}
