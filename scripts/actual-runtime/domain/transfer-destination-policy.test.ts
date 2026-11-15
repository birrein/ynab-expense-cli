import assert from 'node:assert/strict';
import { AssertionError } from 'node:assert';
import test from 'node:test';
import { classifyTransferDestination } from './transfer-destination-policy.ts';
import type { TransferDestinationCandidate, TransferDestinationLedger, TransferDestinationSnapshot } from './transfer-destination-policy.ts';

const candidate: TransferDestinationCandidate = {
  transferDestinationAmendment: true, currency: 'CLP', originId: 'origin', legId: 'origin-leg',
  downstreamId: 'downstream', downstreamLegId: 'downstream-leg', originAccount: 'checking',
  oldDestination: 'old-card', newDestination: 'new-card', date: '2025-11-28', amount: -50000000,
  evidence: 'Bank receipts establish the destination and downstream transfer.', sourceIds: ['abc123', 'def456'],
};

function snapshot(): TransferDestinationSnapshot {
  return {
    accounts: [{ id: 'checking' }, { id: 'old-card' }, { id: 'new-card' }],
    payees: [{ id: 'to-checking', transfer_acct: 'checking' }, { id: 'to-old-card', transfer_acct: 'old-card' }, { id: 'to-new-card', transfer_acct: 'new-card' }],
    transactions: [
      { id: 'origin', account: 'checking', payee: 'to-old-card', transfer_id: 'origin-leg', date: candidate.date, amount: candidate.amount, notes: null, imported_id: null },
      { id: 'origin-leg', account: 'old-card', payee: 'to-checking', transfer_id: 'origin', date: candidate.date, amount: 50000000, notes: null, imported_id: null },
      { id: 'downstream', account: 'new-card', payee: 'to-old-card', transfer_id: 'downstream-leg', date: candidate.date, amount: candidate.amount, notes: null, imported_id: null },
      { id: 'downstream-leg', account: 'old-card', payee: 'to-new-card', transfer_id: 'downstream', date: candidate.date, amount: 50000000, notes: null, imported_id: null },
    ],
    balances: { checking: -50000000, 'old-card': 100000000, 'new-card': -50000000 }, categories: [], rules: [], schedules: [],
  };
}

const copy = <T>(value: T): T => structuredClone(value);

test('classifies a destination change with the established result shape and no mutation', () => {
  const p = copy(candidate), s = snapshot(), ledger: TransferDestinationLedger = {};
  const before = copy({ p, s, ledger });
  assert.deepEqual(classifyTransferDestination(p, s, ledger), {
    action: 'change-destination', id: 'origin', legId: 'origin-leg', oldDestination: 'old-card',
    newDestination: 'new-card', newPayee: 'to-new-card',
  });
  assert.deepEqual({ p, s, ledger }, before);
});

test('classifies an already-amended transfer without adding omitted fields', () => {
  const s = snapshot();
  s.transactions[0]!.payee = 'to-new-card';
  s.transactions[1]!.account = 'new-card';
  assert.deepEqual(classifyTransferDestination(candidate, s, {}), {
    action: 'existing', id: 'origin', legId: 'origin-leg', oldDestination: 'old-card',
    newDestination: 'new-card', newPayee: 'to-new-card',
  });
});

test('preserves public assertion metadata and exact message for an inactive destination amendment', () => {
  const p = { ...candidate, transferDestinationAmendment: false };
  let error: unknown;
  try {
    classifyTransferDestination(p, snapshot(), {});
  } catch (caught) {
    error = caught;
  }
  assert(error instanceof AssertionError);
  assert.equal(error.code, 'ERR_ASSERTION');
  assert.equal(error.actual, false);
  assert.equal(error.expected, true);
  assert.equal(error.operator, 'strictEqual');
  assert.equal(error.generatedMessage, false);
  assert.equal(error.message, 'Expected transfer destination amendment\n\nfalse !== true\n');
});

test('preserves raw malformed-snapshot TypeError and leaves the snapshot unchanged', () => {
  const snapshotWithInvalidTransactions = { ...snapshot(), transactions: {} };
  const invalidSnapshot = snapshotWithInvalidTransactions as unknown as TransferDestinationSnapshot;
  const before = copy(snapshotWithInvalidTransactions);
  assert.throws(() => classifyTransferDestination(candidate, invalidSnapshot, {}), {
    name: 'TypeError', message: 's.transactions.filter is not a function',
  });
  assert.deepEqual(snapshotWithInvalidTransactions, before);
});

test('preserves destination rejection oracles for malformed evidence, accounts, pairs and ledgers', () => {
  const cases: Array<{ candidate?: TransferDestinationCandidate; mutate?: (s: TransferDestinationSnapshot, ledger: TransferDestinationLedger) => void; message: RegExp }> = [
    { candidate: Object.assign(copy(candidate), { extra: true }), message: /Unexpected field extra/ },
    { candidate: { ...candidate, currency: 'NOT_A_BUDGET' }, message: /Unsupported budget/ },
    { candidate: { ...candidate, amount: -1.5 }, message: /Invalid amount/ },
    { candidate: { ...candidate, sourceIds: ['abc123', 'abc123'] }, message: /Bank evidence source IDs required/ },
    { candidate: { ...candidate, newDestination: 'old-card' }, message: /Distinct accounts required/ },
    { candidate: { ...candidate, date: '2025-02-30' }, message: /Invalid date/ },
    { mutate: s => { s.accounts[2]!.closed = true; }, message: /Account unavailable/ },
    { mutate: s => { s.payees.push({ id: 'duplicate', transfer_acct: 'new-card' }); }, message: /Transfer payee unavailable or ambiguous/ },
    { mutate: s => { s.transactions[0]!.reconciled = true; }, message: /Only unreconciled simple transfers/ },
    { mutate: s => { s.transactions[3]!.transfer_id = 'other'; }, message: /Expected values to be strictly equal/ },
    { mutate: s => { s.transactions.push({ id: 'duplicate-credit', account: 'new-card', date: candidate.date, amount: 50000000 }); }, message: /Possible duplicate destination credit/ },
    { mutate: (_s, ledger) => { ledger.records = { source: { transactionId: 'origin' } }; }, message: /Transaction belongs to source ledger/ },
    { mutate: (_s, ledger) => { ledger.cashflows = { source: { id: 'origin', counterpartId: 'unrelated' } }; }, message: /Transfer belongs to cashflow ledger/ },
  ];
  for (const scenario of cases) {
    const p = scenario.candidate ?? copy(candidate), s = snapshot(), ledger: TransferDestinationLedger = {};
    scenario.mutate?.(s, ledger);
    const before = copy({ p, s, ledger });
    assert.throws(() => classifyTransferDestination(p, s, ledger), scenario.message);
    assert.deepEqual({ p, s, ledger }, before);
  }
});
