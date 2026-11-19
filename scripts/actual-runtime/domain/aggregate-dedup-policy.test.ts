import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyAggregateDedup } from './aggregate-dedup-policy.ts';
import type { AggregateDedupCandidate, AggregateDedupLedger, AggregateDedupSnapshot } from './aggregate-dedup-policy.ts';

const component = (id: string, amount: number) => ({ id, account: 'a', date: '2021-05-11', amount, payee: 'mily', category: 'cat', notes: id, imported_id: id, transfer_id: null });
const candidate = (): AggregateDedupCandidate => ({
  aggregateDuplicateRetirement: true, currency: 'CLP', aggregateId: 'agg', sourceId: 'bank:abc', account: 'a', date: '2021-05-11', amount: -23400,
  payee: 'mily', components: [component('one', -18000), component('two', -5400)], statementFileId: 'statement123', evidence: 'One transfer represented by the two component rows.',
});
const snapshot = (): AggregateDedupSnapshot => ({
  accounts: [{ id: 'a' }], categories: [], payees: [], rules: [], schedules: [], balances: { a: -46800 },
  transactions: [{ id: 'agg', account: 'a', date: '2021-05-11', amount: -23400, payee: 'mily', imported_id: 'bank:abc' }, component('one', -18000), component('two', -5400)],
});
const ledger = (): AggregateDedupLedger => ({ cashflows: { 'bank:abc': { id: 'agg', account: 'a', amount: -23400, date: '2021-05-11', type: 'expense' } } });

const unchangedRejection = (mutate: (p: AggregateDedupCandidate, s: AggregateDedupSnapshot, l: AggregateDedupLedger) => void): void => {
  const p = candidate(), s = snapshot(), l = ledger(); mutate(p, s, l);
  const before = structuredClone([p, s, l]);
  assert.throws(() => classifyAggregateDedup(p, s, l));
  assert.deepEqual([p, s, l], before);
};

test('classifies the exact ledger-backed aggregate without changing any input', () => {
  const p = candidate(), s = snapshot(), l = ledger(), before = structuredClone([p, s, l]);
  assert.deepEqual(classifyAggregateDedup(p, s, l), { action: 'retire', id: 'agg' });
  assert.deepEqual([p, s, l], before);
});

test('rejects invalid envelope, component graph, source rows, and aggregate with unchanged inputs', () => {
  const mutations: Array<(p: AggregateDedupCandidate, s: AggregateDedupSnapshot, l: AggregateDedupLedger) => void> = [
    p => { p.aggregateDuplicateRetirement = false; },
    p => { (p as Record<string, unknown>).unexpected = true; },
    p => { p.currency = 'unknown' as AggregateDedupCandidate['currency']; },
    p => { p.date = '2021-02-29'; },
    p => { p.amount = -0; },
    p => { p.components[0]!.amount--; },
    p => { p.components.pop(); },
    p => { p.components[1]!.id = 'one'; },
    (_p, s) => { s.accounts[0]!.closed = true; },
    (_p, s) => { s.transactions[1]!.notes = 'changed'; },
    (_p, _s, l) => { l.cashflows!['bank:abc']!.id = 'other'; },
    p => { p.sourceId = 'bank:other'; },
    p => { p.evidence = ''; },
  ];
  for (const mutate of mutations) unchangedRejection(mutate);
});

test('retains the captured Node 24 assertion diagnostics for representative rejected policies', () => {
  const cases: Array<{ mutate: (p: AggregateDedupCandidate, s: AggregateDedupSnapshot, l: AggregateDedupLedger) => void; message: string }> = [
    { mutate: p => { (p as Record<string, unknown>).unexpected = true; }, message: 'Unknown field' },
    { mutate: p => { p.amount = -0; }, message: 'The expression evaluated to a falsy value:\n\n  assert(Number.isSafeInteger(p.amount)&&p.amount<0)\n' },
    { mutate: p => { p.components[0]!.amount++; }, message: 'Component sum mismatch\n\n-23399 !== -23400\n' },
    { mutate: (_p, s) => { s.transactions[1]!.notes = 'changed'; }, message: "Component mismatch notes\n\n'changed' !== 'one'\n" },
    { mutate: (_p, _s, l) => { l.cashflows!['bank:abc']!.id = 'other'; }, message: 'Ledger mismatch' },
  ];
  for (const { mutate, message } of cases) {
    const p = candidate(), s = snapshot(), l = ledger(); mutate(p, s, l); const before = structuredClone([p, s, l]);
    assert.throws(() => classifyAggregateDedup(p, s, l), { name: 'AssertionError', message });
    assert.deepEqual([p, s, l], before);
  }
});

test('recognizes only a matching prior audit when the aggregate is absent', () => {
  const p = candidate(), s = snapshot(), l = ledger();
  s.transactions = s.transactions.filter(row => row.id !== p.aggregateId);
  l.cashflows!['bank:abc']!.status = 'superseded-duplicate';
  l.aggregateDuplicateRetirements = { agg: { candidate: structuredClone(p), backup: '/backup' } };
  const before = structuredClone([p, s, l]);
  assert.deepEqual(classifyAggregateDedup(p, s, l), { action: 'existing', id: 'agg' });
  assert.deepEqual([p, s, l], before);
  l.aggregateDuplicateRetirements.agg!.candidate.evidence = 'different';
  assert.throws(() => classifyAggregateDedup(p, s, l));
});

test('keeps undefined and null behavior distinct and leaves opaque snapshot fields untouched', () => {
  const p = candidate(), s = snapshot(), l = ledger();
  Object.assign(p, { historicalAggregate: undefined, componentDateEvidence: undefined });
  Object.assign(p.components[0]!, { imported_id: null });
  Object.assign(s.transactions[1]!, { imported_id: undefined, opaque: { retained: true } });
  Object.assign(s, { opaqueSnapshot: { retained: true } });
  const before = structuredClone([p, s, l]);
  assert.deepEqual(classifyAggregateDedup(p, s, l), { action: 'retire', id: 'agg' });
  assert.deepEqual([p, s, l], before);

  const nullHistorical = candidate(); Object.assign(nullHistorical, { historicalAggregate: null });
  assert.throws(() => classifyAggregateDedup(nullHistorical, snapshot(), ledger()));
  const nullReceipt = candidate(); Object.assign(nullReceipt, { componentDateEvidence: null });
  assert.throws(() => classifyAggregateDedup(nullReceipt, snapshot(), ledger()));
});

test('accepts the historically owned aggregate only with exact component ledger and provenance', () => {
  const p = candidate();
  p.sourceId = 'agg';
  p.historicalAggregate = { category: 'cat', notes: 'interest total', imported_id: null };
  const s = snapshot();
  Object.assign(s.transactions[0], { category: 'cat', notes: 'interest total', imported_id: null });
  const l: AggregateDedupLedger = { cashflows: {
    one: { id: 'one', type: 'expense', account: 'a', date: '2021-05-11', amount: -18000 },
    two: { id: 'two', type: 'expense', account: 'a', date: '2021-05-11', amount: -5400 },
  } };
  assert.equal(classifyAggregateDedup(p, s, l).action, 'retire');
  unchangedRejection((q, z, ledgerValue) => { q.sourceId = 'wrong'; Object.assign(z.transactions[0], { category: 'cat', notes: 'interest total', imported_id: null }); Object.assign(ledgerValue, l); });
  const conflict = structuredClone(l); conflict.records = { old: { transactionId: 'agg' } };
  assert.throws(() => classifyAggregateDedup(p, s, conflict));
});

test('accepts only one-day receipt-backed component dates and the exact historical issuer alias', () => {
  const p = candidate(); p.componentDateEvidence = { receiptDate: '2021-05-10', receiptMessageId: 'abcdef1234567890' };
  p.components.forEach(row => { row.date = '2021-05-10'; });
  const s = snapshot(); s.transactions.filter(row => row.id !== 'agg').forEach(row => { row.date = '2021-05-10'; });
  assert.equal(classifyAggregateDedup(p, s, ledger()).action, 'retire');
  unchangedRejection(q => { q.componentDateEvidence = { receiptDate: '2021-05-09', receiptMessageId: 'abcdef1234567890' }; });

  const alias = candidate(); alias.sourceId = 'agg';
  alias.historicalAggregate = { category: 'cat', notes: null, imported_id: null };
  alias.historicalIssuerAlias = { aggregatePayee: 'old', historicalName: 'Falabella', componentName: 'Banco Falabella' };
  const aliasSnapshot = snapshot(); aliasSnapshot.payees = [{ id: 'old', name: 'Falabella' }, { id: 'mily', name: 'Banco Falabella' }];
  Object.assign(aliasSnapshot.transactions[0], { payee: 'old', category: 'cat', notes: null, imported_id: null });
  const aliasLedger: AggregateDedupLedger = { cashflows: {
    one: { id: 'one', type: 'expense', account: 'a', date: '2021-05-11', amount: -18000 },
    two: { id: 'two', type: 'expense', account: 'a', date: '2021-05-11', amount: -5400 },
  } };
  assert.equal(classifyAggregateDedup(alias, aliasSnapshot, aliasLedger).action, 'retire');
  alias.historicalIssuerAlias.componentName = 'Wrong';
  assert.throws(() => classifyAggregateDedup(alias, aliasSnapshot, aliasLedger));
});
