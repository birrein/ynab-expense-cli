import assert from 'node:assert/strict';
import test from 'node:test';
import { validateDistinctStatementTransfer, validateDistinctTransfer } from './cashflow-transfer-evidence-policy.ts';

type Row = Record<string, unknown>;
const activeCalls: unknown[] = [];
const active = (id: unknown): boolean => { activeCalls.push(id); return id === 'prior-account'; };
const statement = () => {
  const c: Row = { type: 'transfer', account: 'a', destination: 'b', date: '2026-07-03', amount: -50000, sourceIds: [], driveFileIds: ['statement1', 'statement2'], distinctStatementTransfer: { existingOriginId: 'origin', existingDestinationId: 'leg', existingSourceId: 'def', existingStatementDate: '2026-07-08', statementFileId: 'statement1', evidence: 'Verified statement' } };
  const prior: Row = { id: 'origin', account: 'prior-account', date: '2026-07-07', amount: -50000, transfer_id: 'leg', payee: 'to-b', notes: 'ref def', category: null, is_parent: false, is_child: false };
  const leg: Row = { id: 'leg', account: 'b', date: '2026-07-07', amount: 50000, transfer_id: 'origin', payee: 'to-prior', notes: 'ref def', category: null, is_parent: false, is_child: false };
  const s: Row = { transactions: [prior, leg], payees: [{ id: 'to-b', transfer_acct: 'b' }, { id: 'to-prior', transfer_acct: 'prior-account' }] };
  return { c, s, d: c.distinctStatementTransfer as Row, prior, leg };
};
const plain = () => {
  const c: Row = { type: 'transfer', account: 'a', destination: 'b', date: '2026-07-03', amount: -50000, sourceIds: ['abc'], driveFileIds: ['statement1'], distinctTransfer: { existingOriginId: 'origin', existingDestinationId: 'leg', existingSourceIds: ['def'], statementFileId: 'statement1', evidence: 'Verified transfer' } };
  const prior: Row = { id: 'origin', account: 'prior-account', date: c.date, amount: -50000, transfer_id: 'leg', category: null, is_parent: false, is_child: false };
  const leg: Row = { id: 'leg', account: 'b', date: c.date, amount: 50000, transfer_id: 'origin', category: null, is_parent: false, is_child: false };
  return { c, s: { transactions: [prior, leg] } as Row, d: c.distinctTransfer as Row, prior, leg };
};
const checkStatement = (x: ReturnType<typeof statement>) => validateDistinctStatementTransfer(x.c, x.s, active);
const checkPlain = (x: ReturnType<typeof plain>) => validateDistinctTransfer(x.c, x.s, active);

test('statement transfer validates inclusive one-day statement date and calls active-account predicate', () => {
  const x = statement(); activeCalls.length = 0;
  assert.deepEqual(checkStatement(x), { action: 'valid' });
  assert.deepEqual(activeCalls, ['prior-account']);
  const before = structuredClone({ c: x.c, s: x.s });
  assert.deepEqual({ c: x.c, s: x.s }, before);
});

test('statement transfer preserves ordered invalid and conflicting reasons', () => {
  const invalid = statement(); invalid.d.evidence = '';
  assert.deepEqual(checkStatement(invalid), { action: 'review', reason: 'Invalid distinct statement transfer evidence' });
  const conflict = statement(); conflict.leg.amount = 1;
  assert.deepEqual(checkStatement(conflict), { action: 'review', reason: 'Conflicting distinct statement transfer pair' });
});

test('statement transfer preserves source, date, payee and substring-note distinctions', () => {
  const x = statement(); x.d.existingSourceId = 'abcdef0123456789'; x.c.sourceIds = ['abcdef0123456789'];
  assert.deepEqual(checkStatement(x), { action: 'review', reason: 'Invalid distinct statement transfer evidence' });
  const note = statement(); note.prior.notes = 'source def\nother';
  assert.deepEqual(checkStatement(note), { action: 'valid' });
  const payee = statement(); payee.prior.payee = 'wrong';
  assert.deepEqual(checkStatement(payee), { action: 'review', reason: 'Conflicting distinct statement transfer pair' });
  const nanDate = statement(); nanDate.prior.date = 'not-a-date'; nanDate.leg.date = nanDate.prior.date;
  assert.deepEqual(checkStatement(nanDate), { action: 'valid' });
});

test('plain transfer preserves ordered reasons, source-ID uniqueness and pair rules without payee or notes checks', () => {
  const invalid = plain(); invalid.d.evidence = '';
  assert.deepEqual(checkPlain(invalid), { action: 'review', reason: 'Invalid distinct transfer evidence' });
  const overlap = plain(); overlap.d.existingSourceIds = ['def', 'def'];
  assert.deepEqual(checkPlain(overlap), { action: 'review', reason: 'Invalid distinct transfer evidence' });
  const valid = plain(); valid.prior.payee = 'changed'; valid.prior.notes = 'unverified';
  assert.deepEqual(checkPlain(valid), { action: 'valid' });
  const conflict = plain(); conflict.leg.date = '2026-07-04';
  assert.deepEqual(checkPlain(conflict), { action: 'review', reason: 'Conflicting distinct transfer pair' });
});
