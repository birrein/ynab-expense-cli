import assert from 'node:assert/strict';
import { BUDGETS } from '../../actual-daily-policy.mjs';
export interface OpeningCandidate {
  statementInvestmentOpening: boolean; currency: string; name: string; date: string; amount: number;
  sourceId: string; statementFileId: string; evidence: string;
}
export interface OpeningAccount { id: string; name: string; closed?: boolean; offbudget?: boolean }
export interface OpeningPayee { id: string; name?: string; transfer_acct?: string | null }
export interface OpeningTransaction {
  id: string; account: string; date: string; amount: number; category?: string | null; payee?: string | null;
  notes?: string | null; starting_balance_flag?: boolean; cleared?: boolean; is_parent?: boolean;
  is_child?: boolean; transfer_id?: string | null;
}
export interface OpeningSnapshot {
  accounts: OpeningAccount[]; payees: OpeningPayee[]; transactions: OpeningTransaction[];
  categories: { id: string; name: string; is_income?: boolean; hidden?: boolean }[];
  balances: Record<string, number>; rules: unknown[]; schedules: unknown[];
}
export interface OpeningAudit {
  status: string; candidate: OpeningCandidate; backup: string; id?: string; openingId?: string; verifiedAt?: string;
}
export interface OpeningLedger {
  investmentOpenings?: Record<string, OpeningAudit>; records?: Record<string, unknown>; cashflows?: Record<string, unknown>;
}
export type OpeningAction = { action: 'existing'; id: string; openingId: string } |
  { action: 'create'; openingCategory: string; startingPayee: string; notes: string };
const fields = new Set(['statementInvestmentOpening','currency','name','date','amount','sourceId','statementFileId','evidence']);
const canon = (v: unknown): unknown => Array.isArray(v) ? v.map(canon) : v && typeof v === 'object'
  ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canon((v as Record<string, unknown>)[k])])) : v;
export const eq = (a: unknown, b: unknown, message: string) => assert.deepEqual(canon(a), canon(b), message);
const notesFor = (c: OpeningCandidate) => `Saldo inicial de caja verificado en cartola; historial anterior no reconstruido.\nhttps://drive.google.com/file/d/${c.statementFileId}/view\nsource=${c.sourceId}`;
export function classifyInvestmentOpening(c: OpeningCandidate, s: OpeningSnapshot, ledger: OpeningLedger): OpeningAction {
  assert.equal(c.statementInvestmentOpening, true);
  for (const k of Object.keys(c)) assert(fields.has(k), 'Unexpected field ' + k);
  assert(Object.hasOwn(BUDGETS, c.currency), 'Unsupported currency');
  assert(typeof c.name === 'string' && c.name.trim() === c.name && c.name.length > 0, 'Invalid account name');
  assert(typeof c.date === 'string' && /^\d{4}-\d\d-\d\d$/.test(c.date) && Number.isFinite(Date.parse(c.date)) && new Date(c.date + 'T12:00:00Z').toISOString().slice(0,10) === c.date, 'Invalid date');
  assert(Number.isSafeInteger(c.amount) && c.amount > 0, 'Invalid opening amount');
  assert(typeof c.sourceId === 'string' && /^checkpoint:[A-Za-z0-9:_-]+$/.test(c.sourceId), 'Invalid source');
  assert(typeof c.statementFileId === 'string' && /^[A-Za-z0-9_-]{8,}$/.test(c.statementFileId), 'Invalid statement');
  assert(typeof c.evidence === 'string' && c.evidence.trim(), 'Missing evidence');
  const categories = s.categories.filter(x => x.name.toLowerCase() === 'starting balances' && x.is_income && !x.hidden);
  assert.equal(categories.length, 1, 'Expected one active Starting Balances category');
  const payees = s.payees.filter(x => x.name?.toLowerCase() === 'starting balance' && !x.transfer_acct);
  assert.equal(payees.length, 1, 'Expected one Starting Balance payee');
  const matches = s.accounts.filter(x => x.name.trim().toLocaleLowerCase() === c.name.toLocaleLowerCase());
  const audit = ledger.investmentOpenings?.[c.sourceId];
  if (audit) {
    assert.equal(audit.status, 'complete', 'Pending investment opening requires investigation');
    eq(audit.candidate, c, 'Audit candidate differs');
    assert.equal(matches.length, 1); const a = matches[0];
    assert.equal(a.id, audit.id); assert(!a.closed && !a.offbudget, 'Account unavailable');
    assert.equal(s.payees.filter(p => p.transfer_acct === a.id).length, 1);
    const t = s.transactions.find(t => t.id === audit.openingId);
    assert(t && t.account === a.id && t.date === c.date && t.amount === c.amount && t.starting_balance_flag === true && t.category === categories[0].id && t.payee === payees[0].id && t.notes === notesFor(c), 'Audited opening differs');
    return { action: 'existing', id: a.id, openingId: t.id };
  }
  assert.equal(matches.length, 0, 'Account name already exists without audit');
  assert(!ledger.records?.[c.sourceId] && !ledger.cashflows?.[c.sourceId], 'Source already used');
  assert(!s.transactions.some(t => String(t.notes ?? '').includes('source=' + c.sourceId)), 'Source already present');
  return { action: 'create', openingCategory: categories[0].id, startingPayee: payees[0].id, notes: notesFor(c) };
}
