import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyAggregateTransfer } from './aggregate-transfer-policy.ts';
import type { AggregateTransferCandidate, AggregateTransferLedger, AggregateTransferSnapshot, AggregateTransferRow } from './aggregate-transfer-policy.ts';

const row = (id: string, account: string, amount: number, payee: string, transfer_id: string, notes: string | null, imported_id: string | null): AggregateTransferRow => ({
  id, account, date: '2021-07-05', amount, payee, transfer_id, category: null, notes, imported_id,
});
const orig = row('orig', 'a', -240, 'to-b', 'leg', 'historical-origin', 'historical-origin');
const leg = row('leg', 'b', 240, 'to-a', 'orig', 'historical-leg', 'historical-leg');
const candidate = (): AggregateTransferCandidate => ({
  aggregateTransferRetirement: true, currency: 'CLP', originAccount: 'a', destination: 'b', date: '2021-07-05', amount: -240,
  oldOrigin: structuredClone(orig), oldDestination: structuredClone(leg),
  components: [{ originId: 'o1', destinationId: 'l1', sourceId: 'bank:one' }, { originId: 'o2', destinationId: 'l2', sourceId: 'bank:two' }],
  statementFileId: 'statement123', evidence: 'One aggregate is the same two sourced transfers.',
});
const snapshot = (): AggregateTransferSnapshot => ({
  accounts: [{ id: 'a' }, { id: 'b' }], payees: [{ id: 'to-a', transfer_acct: 'a' }, { id: 'to-b', transfer_acct: 'b' }],
  transactions: [structuredClone(orig), structuredClone(leg), row('o1', 'a', -200, 'to-b', 'l1', null, 'bank:one'), row('l1', 'b', 200, 'to-a', 'o1', null, null), row('o2', 'a', -40, 'to-b', 'l2', null, 'bank:two'), row('l2', 'b', 40, 'to-a', 'o2', null, null)],
  balances: { a: -480, b: 480 },
});
const ledger = (): AggregateTransferLedger => ({ cashflows: {
  'bank:one': { type: 'transfer', id: 'o1', counterpartId: 'l1' },
  'bank:two': { type: 'transfer', id: 'o2', counterpartId: 'l2' },
} });

test('preserves the exact legacy amount-zero guard diagnostic and rejected inputs', () => {
  const p = candidate(), s = snapshot(), l = ledger(); p.amount = 0;
  const before = structuredClone([p, s, l]);
  assert.throws(() => classifyAggregateTransfer(p, s, l), {
    name: 'AssertionError',
    message: 'The expression evaluated to a falsy value:\n\n  assert(Number.isSafeInteger(p.amount)&&p.amount<0)\n',
  });
  assert.deepEqual([p, s, l], before);
});

test('plans retirement from matching component ledger and financial graph without mutation', () => {
  const p = candidate(), s = snapshot(), l = ledger(), before = structuredClone([p, s, l]);
  assert.deepEqual(classifyAggregateTransfer(p, s, l), { action: 'retire', id: 'orig', legId: 'leg' });
  assert.deepEqual([p, s, l], before);
});

test('recognizes exact prior retirement audit without changing state', () => {
  const p = candidate(), s = snapshot(), l = ledger();
  s.transactions = s.transactions.filter(t => t.id !== 'orig' && t.id !== 'leg');
  l.aggregateTransferRetirements = { orig: { candidate: structuredClone(p), backup: '/backup' } } as unknown as NonNullable<AggregateTransferLedger['aggregateTransferRetirements']>;
  const before = structuredClone([p, s, l]);
  assert.deepEqual(classifyAggregateTransfer(p, s, l), { action: 'existing', id: 'orig', legId: 'leg' });
  assert.deepEqual([p, s, l], before);
});

test('pins legacy validation diagnostics and leaves rejected candidate, graph, ledger unchanged', () => {
  const cases: Array<{ mutate: (p: AggregateTransferCandidate, s: AggregateTransferSnapshot, l: AggregateTransferLedger) => void; message: string }> = [
    { mutate: p => { p.aggregateTransferRetirement = false; }, message: 'Expected values to be strictly equal:\n\nfalse !== true\n' },
    { mutate: p => { (p as Record<string, unknown>).unexpected = true; }, message: 'The expression evaluated to a falsy value:\n\n  assert(keys.has(k))\n' },
    { mutate: p => { p.currency = 'NOPE' as AggregateTransferCandidate['currency']; }, message: 'The expression evaluated to a falsy value:\n\n  assert(Object.hasOwn(BUDGETS,p.currency))\n' },
    { mutate: p => { p.evidence = ''; }, message: "The expression evaluated to a falsy value:\n\n  assert(typeof p[k]==='string'&&p[k].trim())\n" },
    { mutate: p => { p.components[0].sourceId = 'bad'; }, message: 'Component ledger mismatch' },
    { mutate: (_p, s) => { s.transactions[0].amount++; }, message: 'Historical mismatch amount\n\n-239 !== -240\n' },
  ];
  for (const { mutate, message } of cases) {
    const p = candidate(), s = snapshot(), l = ledger(); mutate(p, s, l); const before = structuredClone([p, s, l]); let caught: unknown;
    try { classifyAggregateTransfer(p, s, l); } catch (error) { caught = error; }
    assert(caught instanceof assert.AssertionError); assert.equal(caught.message, message); assert.deepEqual([p, s, l], before);
  }
});
