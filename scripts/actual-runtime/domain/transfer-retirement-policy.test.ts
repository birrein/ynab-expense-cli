import assert from 'node:assert/strict';
import { AssertionError } from 'node:assert';
import test from 'node:test';
import { classifyTransferRetirement, type TransferRetirementCandidate, type TransferRetirementLedger, type TransferRetirementSnapshot } from './transfer-retirement-policy.ts';

const candidate: TransferRetirementCandidate = {
  historicalTransferRetirement: true,
  currency: 'CLP',
  originId: 'origin',
  legId: 'origin-leg',
  originAccount: 'checking',
  destination: 'savings',
  date: '2026-04-01',
  amount: -42300000,
  driveFileIds: ['statementOne', 'statementTwo'],
  evidence: 'Both reviewed bank statements cover both accounts and date and show no transfer.',
};

function snapshot(): TransferRetirementSnapshot {
  return {
    accounts: [{ id: 'checking' }, { id: 'savings' }],
    payees: [{ id: 'to-checking', transfer_acct: 'checking' }, { id: 'to-savings', transfer_acct: 'savings' }],
    transactions: [
      { id: 'origin', account: 'checking', payee: 'to-savings', transfer_id: 'origin-leg', date: candidate.date, amount: candidate.amount, notes: null, imported_id: null },
      { id: 'origin-leg', account: 'savings', payee: 'to-checking', transfer_id: 'origin', date: candidate.date, amount: -candidate.amount, notes: null, imported_id: null },
    ],
    balances: { checking: candidate.amount, savings: -candidate.amount },
    categories: [], rules: [], schedules: [],
  };
}

const clone = <T>(value: T): T => structuredClone(value);

test('classifies the exact historical pair and preserves the public result without mutation', () => {
  const p = clone(candidate), s = snapshot(), ledger = {};
  const before = clone({ p, s, ledger });
  assert.deepEqual(classifyTransferRetirement(p, s, ledger), { action: 'retire', id: 'origin', legId: 'origin-leg' });
  assert.deepEqual({ p, s, ledger }, before);
});

test('requires reviewed evidence, two accounts and an exact simple unreconciled reciprocal pair', () => {
  const cases: Array<{ candidate?: TransferRetirementCandidate; mutate?: (s: TransferRetirementSnapshot, ledger: TransferRetirementLedger) => void; message: RegExp }> = [
    { candidate: { ...candidate, driveFileIds: ['sameFile1', 'sameFile1'] }, message: /Two distinct verified statement IDs required/ },
    { candidate: Object.assign({ ...candidate }, { extra: true }), message: /Unexpected field extra/ },
    { mutate: s => { s.accounts[1]!.offbudget = true; }, message: /Account unavailable/ },
    { mutate: s => { s.transactions[0]!.reconciled = true; }, message: /Only unreconciled unscheduled simple transfers/ },
    { mutate: s => { s.transactions[1]!.schedule = 'scheduled'; }, message: /Only unreconciled unscheduled simple transfers/ },
    { mutate: s => { s.transactions[0]!.notes = 'source note'; }, message: /Expected values to be strictly equal/ },
    { mutate: s => { s.transactions[1]!.amount = 0; }, message: /Expected values to be strictly equal/ },
    { mutate: (_s, ledger) => { ledger.records = { source: { transactionId: 'origin' } }; }, message: /Transaction belongs to source ledger/ },
    { mutate: (_s, ledger) => { ledger.cashflows = { source: { id: 'unrelated', counterpartId: 'origin-leg' } }; }, message: /Transaction belongs to cashflow ledger/ },
  ];
  for (const scenario of cases) {
    const p = scenario.candidate ?? clone(candidate), s = snapshot(), ledger: TransferRetirementLedger = {};
    scenario.mutate?.(s, ledger);
    const before = clone({ p, s, ledger });
    assert.throws(() => classifyTransferRetirement(p, s, ledger), scenario.message);
    assert.deepEqual({ p, s, ledger }, before);
  }
});

test('requires an exactly matching completed audit when both transfer legs are absent', () => {
  const s = snapshot();
  s.transactions = [];
  const ledger: TransferRetirementLedger = { historicalTransferRetirements: { origin: { candidate, backup: '/backup' } } };
  assert.deepEqual(classifyTransferRetirement(candidate, s, ledger), { action: 'existing', id: 'origin', legId: 'origin-leg' });
  const mismatched: TransferRetirementLedger = { historicalTransferRetirements: { origin: { candidate: { ...candidate, evidence: 'different' } } } };
  assert.throws(() => classifyTransferRetirement(candidate, s, mismatched), error => error instanceof AssertionError && error.message.startsWith('Retirement audit mismatch'));
  assert.throws(() => classifyTransferRetirement(candidate, s, {}), { name: 'AssertionError', message: 'Missing pair without completed audit' });
});

test('preserves exact assertion metadata and raw malformed-snapshot TypeError', () => {
  let error: unknown;
  try {
    classifyTransferRetirement({ ...candidate, historicalTransferRetirement: false }, snapshot(), {});
  } catch (caught) {
    error = caught;
  }
  assert(error instanceof AssertionError);
  assert.equal(error.code, 'ERR_ASSERTION');
  assert.equal(error.actual, false);
  assert.equal(error.expected, true);
  assert.equal(error.operator, 'strictEqual');
  assert.equal(error.generatedMessage, false);
  assert.equal(error.message, 'Expected historical transfer retirement\n\nfalse !== true\n');

  const malformed = { ...snapshot(), transactions: {} };
  const invalidSnapshot = malformed as unknown as TransferRetirementSnapshot;
  assert.throws(() => classifyTransferRetirement(candidate, invalidSnapshot, {}), { name: 'TypeError', message: 's.transactions.filter is not a function' });
});
