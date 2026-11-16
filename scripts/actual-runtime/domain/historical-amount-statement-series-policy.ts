import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { assertAuditedLineage } from './shared-installment-lineage-policy.ts';

type Snapshot = { id: string; date: string; amount: number; notes?: unknown; account?: unknown; payee?: unknown; category?: unknown; is_parent?: unknown; is_child?: unknown; transfer_id?: unknown; [key: string]: unknown };
type Candidate = { currency: unknown; oldTransaction: Snapshot; newAmount: number; statementId: string; statementSeries: unknown };
type State = { transactions: Snapshot[] };
type Retry = { verifiedAt: unknown };
type Ledger = Parameters<typeof assertAuditedLineage>[2];

const canonical = (v: unknown): unknown => Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canonical((v as Record<string, unknown>)[k])])) : v;
const equal = (a: unknown, b: unknown, message: string): void => assert.deepEqual(canonical(a), canonical(b), message);
const validDate = (x: unknown): x is string => typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x) && Number.isFinite(Date.parse(x + 'T12:00:00Z')) && new Date(x + 'T12:00:00Z').toISOString().slice(0, 10) === x;
const month = (x: string): number => Number(x.slice(0, 4)) * 12 + Number(x.slice(5, 7));
function installmentSignature(t: Snapshot, n: number, total: number): string {
  assert(typeof t.notes === 'string' && /#cuotas\b/i.test(t.notes), 'Installment note missing');
  const re = new RegExp(`(?<!\\d)0?${n}/0?${total}(?!\\d)`, 'g');
  assert.equal([...t.notes.matchAll(re)].length, 1, 'Installment number missing or ambiguous');
  return t.notes.replace(re, '<installment>');
}

export function validateStatementSeries(p: Candidate, s: State, ledger: Ledger, retry: Retry | undefined): void {
  const e = p.statementSeries as Record<string, unknown> & { number: number; total: number }, old = p.oldTransaction;
  assert(e && typeof e === 'object' && !Array.isArray(e), 'Statement series required');
  assert(Number.isInteger(e.number) && Number.isInteger(e.total) && e.number > 1 && e.number <= e.total && e.total <= 120, 'Invalid installment number');
  const terminal = e.number === e.total;
  equal(Object.keys(e).sort(), ['purchaseStatementId', 'number', 'total', 'previous', terminal ? 'previous2' : 'next'].sort(), 'Unexpected statement series fields');
  assert(p.currency === 'CLP' && old.amount % 100 === 0 && p.newAmount % 100 === 0 && Math.abs(p.newAmount - old.amount) <= 1000, 'Statement-only amount correction exceeds rounding bounds');
  assert(typeof e.purchaseStatementId === 'string' && /^[A-Za-z0-9_-]{8,}$/.test(e.purchaseStatementId) && e.purchaseStatementId !== p.statementId, 'Original and target statement IDs must be valid and distinct');
  if (terminal) assert(e.total >= 3, 'Final installment needs two prior neighbors');
  const prev = e.previous as Snapshot, other = (terminal ? e.previous2 : e.next) as Snapshot;
  for (const t of [old, prev, other]) assert(t && typeof t.id === 'string' && validDate(t.date), 'Invalid installment snapshot');
  assert.equal(new Set([old.id, prev.id, other.id]).size, 3, 'Series identities overlap');
  assert.equal(month(old.date) - month(prev.date), 1, 'Previous billing month mismatch');
  if (terminal) assert.equal(month(prev.date) - month(other.date), 1, 'Earlier billing month mismatch');
  else assert.equal(month(other.date) - month(old.date), 1, 'Next billing month mismatch');
  const sig = installmentSignature(old, e.number, e.total);
  assert.equal(installmentSignature(prev, e.number - 1, e.total), sig, 'Previous series mismatch');
  assert.equal(installmentSignature(other, terminal ? e.number - 2 : e.number + 1, e.total), sig, 'Neighbor series mismatch');
  for (const peer of [prev, other]) {
    assert(peer.account === old.account && peer.payee === old.payee && peer.category === old.category && !peer.is_parent && !peer.is_child && !peer.transfer_id, 'Neighbor identity mismatch');
    const found = s.transactions.filter(t => t.id === peer.id); assert.equal(found.length, 1, 'Neighbor missing or duplicated');
    if (retry) assertAuditedLineage(peer, found[0]!, ledger, p.currency, retry.verifiedAt, 'Neighbor changed');
    else equal(found[0], peer, 'Neighbor changed');
  }
}
