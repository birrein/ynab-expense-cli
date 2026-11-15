import assert from 'node:assert/strict';
import { BUDGETS } from '../../actual-daily-policy.mjs';

export interface TransferRetirementCandidate {
  historicalTransferRetirement: unknown;
  currency: string;
  originId: string;
  legId: string;
  originAccount: string;
  destination: string;
  date: string;
  amount: number;
  driveFileIds: string[];
  evidence: string;
  [key: string]: unknown;
}

export interface TransferRetirementTransaction {
  id: string;
  account?: string;
  payee?: string | null;
  transfer_id?: string | null;
  date?: string;
  amount?: number;
  notes?: string | null;
  imported_id?: string | null;
  category?: unknown;
  is_parent?: unknown;
  is_child?: unknown;
  parent_id?: unknown;
  subtransactions?: unknown[] | null;
  reconciled?: unknown;
  schedule?: unknown;
  [key: string]: unknown;
}

export interface TransferRetirementSnapshot {
  accounts: Array<{ id: string; closed?: unknown; offbudget?: unknown; [key: string]: unknown }>;
  payees: Array<{ id: string; transfer_acct?: string | null; [key: string]: unknown }>;
  transactions: TransferRetirementTransaction[];
  balances: Record<string, number>;
  [key: string]: unknown;
}

export interface TransferRetirementLedger {
  records?: Record<string, { transactionId: string; [key: string]: unknown }>;
  cashflows?: Record<string, { id: string; counterpartId: string; [key: string]: unknown }>;
  historicalTransferRetirements?: Record<string, TransferRetirementAudit>;
  [key: string]: unknown;
}

export interface TransferRetirementAudit {
  candidate: unknown;
  legId?: string;
  backup?: string | null;
  verifiedAt?: string;
}

export interface TransferRetirementResult {
  action: 'retire' | 'existing';
  id: string;
  legId: string;
}

const retirementFields = new Set(['historicalTransferRetirement', 'currency', 'originId', 'legId', 'originAccount', 'destination', 'date', 'amount', 'driveFileIds', 'evidence']);
const canon = (v: unknown): unknown => Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canon((v as Record<string, unknown>)[k])])) : v;

export const equalTransferRetirement = (a: unknown, b: unknown, message?: string): void => assert.deepEqual(canon(a), canon(b), message);

export function classifyTransferRetirement(p: TransferRetirementCandidate, s: TransferRetirementSnapshot, ledger: TransferRetirementLedger): TransferRetirementResult {
  assert.equal(p.historicalTransferRetirement, true, 'Expected historical transfer retirement');
  for (const k of Object.keys(p)) assert(retirementFields.has(k), `Unexpected field ${k}`);
  assert(Object.hasOwn(BUDGETS, p.currency), 'Unsupported budget');
  for (const k of ['originId', 'legId', 'originAccount', 'destination', 'date', 'evidence'] as const) assert(typeof p[k] === 'string' && p[k].trim(), `Missing ${k}`);
  assert(/^\d{4}-\d{2}-\d{2}$/.test(p.date) && !Number.isNaN(Date.parse(p.date)) && new Date(p.date + 'T12:00:00Z').toISOString().slice(0, 10) === p.date, 'Invalid date');
  assert(Number.isSafeInteger(p.amount) && p.amount < 0, 'Invalid amount'); assert.notEqual(p.originId, p.legId); assert.notEqual(p.originAccount, p.destination);
  assert(Array.isArray(p.driveFileIds) && p.driveFileIds.length === 2 && new Set(p.driveFileIds).size === 2 && p.driveFileIds.every(x => typeof x === 'string' && /^[A-Za-z0-9_-]{8,}$/.test(x)), 'Two distinct verified statement IDs required');
  for (const id of [p.originAccount, p.destination]) assert(s.accounts.some(a => a.id === id && !a.closed && !a.offbudget), 'Account unavailable');
  const legs = s.transactions.filter(t => [p.originId, p.legId].includes(t.id));
  if (!legs.length) {
    const audit = ledger.historicalTransferRetirements?.[p.originId];
    assert(audit, 'Missing pair without completed audit');
    equalTransferRetirement(audit.candidate, p, 'Retirement audit mismatch');
    return { action: 'existing', id: p.originId, legId: p.legId };
  }
  assert.equal(legs.length, 2, 'Transfer pair missing or ambiguous');
  const o = legs.find(t => t.id === p.originId), l = legs.find(t => t.id === p.legId); assert(o && l, 'Transfer pair missing');
  for (const t of [o, l]) {
    assert(!t.is_parent && !t.is_child && !t.parent_id && !t.subtransactions?.length && !t.reconciled && !t.schedule, 'Only unreconciled unscheduled simple transfers');
    assert.equal(t.category ?? null, null); assert.equal(t.imported_id ?? null, null); assert.equal(t.notes ?? null, null); assert.equal(t.date, p.date);
  }
  for (const x of Object.values(ledger.records ?? {})) assert(![p.originId, p.legId].includes(x.transactionId), 'Transaction belongs to source ledger');
  for (const x of Object.values(ledger.cashflows ?? {})) assert(![p.originId, p.legId].includes(x.id) && ![p.originId, p.legId].includes(x.counterpartId), 'Transaction belongs to cashflow ledger');
  const payee = (id: string) => {
    const a = s.payees.filter(x => x.transfer_acct === id);
    assert.equal(a.length, 1, 'Transfer payee unavailable or ambiguous');
    return a[0]!.id;
  };
  assert.equal(o.account, p.originAccount); assert.equal(o.amount, p.amount); assert.equal(o.payee, payee(p.destination)); assert.equal(o.transfer_id, l.id);
  assert.equal(l.account, p.destination); assert.equal(l.amount, -p.amount); assert.equal(l.payee, payee(p.originAccount)); assert.equal(l.transfer_id, o.id);
  return { action: 'retire', id: o.id, legId: l.id };
}
