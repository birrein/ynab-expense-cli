import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';

type TransactionSnapshot = {
  id: string;
  amount?: unknown;
  date?: unknown;
  [key: string]: unknown;
};
type LineageCandidate = {
  historicalExpenseAmountCorrection?: unknown;
  historicalInstallmentDateCorrection?: unknown;
  currency?: unknown;
  oldTransaction?: TransactionSnapshot | null;
  newAmount?: unknown;
  newDate?: unknown;
};
type Audit = {
  candidate?: LineageCandidate | null;
  verifiedAt?: unknown;
  backup?: unknown;
  status?: unknown;
};
type AuditMap = Record<string, Audit | null | undefined> | null | undefined;
type LineageLedger = {
  historicalExpenseAmountCorrections?: AuditMap;
  historicalInstallmentDateCorrections?: AuditMap;
};

const canonical = (x: unknown): unknown => Array.isArray(x) ? x.map(canonical) : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).sort().map(k => [k, canonical((x as Record<string, unknown>)[k])])) : x;
const same = (a: unknown, b: unknown): boolean => isDeepStrictEqual(canonical(a), canonical(b));
const time = (x: unknown): number => typeof x === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(x) ? Date.parse(x) : NaN;

// Only for an exact completed retry. New operations must compare snapshots directly.
export function assertAuditedLineage(original: TransactionSnapshot, current: unknown, ledger: LineageLedger, currency: unknown, verifiedAt: unknown, message: unknown): void {
  if (same(original, current)) return;
  let expected = structuredClone(original), after = time(verifiedAt);
  assert(Number.isFinite(after), (message as string) + ': invalid original verification time');
  const used = new Set<string>();
  for (let i = 0; i < 2; i++) {
    const candidates: { key: 'historicalExpenseAmountCorrections' | 'historicalInstallmentDateCorrections'; field: 'amount' | 'date'; value: unknown; at: number }[] = [];
    for (const [key, field, value, kind] of [
      ['historicalExpenseAmountCorrections', 'amount', 'newAmount', 'historicalExpenseAmountCorrection'],
      ['historicalInstallmentDateCorrections', 'date', 'newDate', 'historicalInstallmentDateCorrection'],
    ] as const) {
      const audit = ledger[key]?.[expected.id], p = audit?.candidate, at = time(audit?.verifiedAt);
      if (!audit || used.has(key) || !p || p[kind] !== true || p.currency !== currency || p.oldTransaction?.id !== expected.id || !same(p.oldTransaction, expected) || !Number.isFinite(at) || at <= after || typeof audit.backup !== 'string' || !audit.backup.trim()) continue;
      if (key === 'historicalInstallmentDateCorrections' && audit.status !== 'complete') continue;
      if (key === 'historicalExpenseAmountCorrections' && audit.status !== undefined && audit.status !== 'complete') continue;
      if (field === 'amount' && (!Number.isSafeInteger(p[value]) || (p[value] as number) >= 0 || p[value] === expected.amount)) continue;
      if (field === 'date' && (typeof p[value] !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(p[value]) || p[value] === expected.date)) continue;
      candidates.push({ key, field, value: p[value], at });
    }
    assert.equal(candidates.length, 1, (message as string) + ': missing or ambiguous verified link');
    const next = candidates[0]!;
    used.add(next.key); expected = { ...expected, [next.field]: next.value }; after = next.at;
    if (same(expected, current)) return;
  }
  assert.fail((message as string) + ': unverified transaction changes');
}
