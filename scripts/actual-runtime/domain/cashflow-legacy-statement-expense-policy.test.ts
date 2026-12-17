import assert from 'node:assert/strict';
import test from 'node:test';

type Row = Record<string, unknown>;
interface Fixture {
  candidate: Row & {
    type: string; date: string; account: string; amount: number; payeeName: string; sourceIds: string[];
    driveFileIds: string[]; distinctLegacyStatementExpense: Row & { existingTransaction: Row };
  };
  snapshot: { transactions: Row[]; payees: Row[] };
}

const fixture = (): Fixture => {
  const prior: Row = {
    id: 'prior', account: 'account', date: '2025-12-07', amount: -600,
    payee: 'prior-payee', category: 'food', notes: 'Prior purchase', imported_id: null,
    transfer_id: null, is_parent: false, is_child: false,
  };
  return {
    candidate: {
      type: 'expense', date: '2025-12-11', account: 'account', amount: -600, payeeName: 'New Shop',
      sourceIds: ['aabbccddeeff0011'], driveFileIds: ['statement1'],
      distinctLegacyStatementExpense: {
        statementFileId: 'statement1', existingReceiptId: 'abcdef0123456789',
        newStatementDescriptor: 'Shop purchase', existingStatementDescriptor: 'Old Merchant',
        existingTransaction: structuredClone(prior), evidence: 'Separate statement rows and prior receipt verified.',
      },
    },
    snapshot: { transactions: [prior], payees: [{ id: 'prior-payee', name: 'Old Merchant' }] },
  };
};

const loadPolicy = async () => (await import('./cashflow-legacy-statement-expense-policy.ts')).validateDistinctLegacyStatementExpense;
let validate: Awaited<ReturnType<typeof loadPolicy>>;
const reason = (x: Fixture, expected: string, payeeAction: 'existing' | 'create' = 'existing') =>
  assert.deepEqual(validate(x.candidate, x.snapshot, payeeAction), { action: 'review', reason: expected });

test('legacy statement expense keeps its two exact ordered rejection reasons', async () => {
  validate = await loadPolicy();
  const invalid = fixture(); invalid.candidate.type = 'income'; invalid.snapshot.transactions[0].notes = 'Changed prior';
  reason(invalid, 'Invalid legacy statement evidence');
  const conflicting = fixture(); conflicting.snapshot.transactions[0].notes = 'Changed prior';
  reason(conflicting, 'Conflicting legacy statement expense');
});

test('legacy statement expense accepts an exact different-merchant prior without mutating inputs', async () => {
  validate = await loadPolicy();
  const x = fixture(), before = structuredClone(x);
  assert.deepEqual(validate(x.candidate, x.snapshot, 'existing'), { action: 'valid' });
  assert.deepEqual(x, before);
});

test('legacy statement expense enforces exact evidence shape, receipt format and source overlap order', async () => {
  validate = await loadPolicy();
  for (const mutate of [
    (x: Fixture) => { x.candidate.distinctLegacyStatementExpense.extra = true; },
    (x: Fixture) => { delete x.candidate.distinctLegacyStatementExpense.evidence; },
    (x: Fixture) => { x.candidate.distinctLegacyStatementExpense.evidence = '  '; },
    (x: Fixture) => { x.candidate.distinctLegacyStatementExpense.existingReceiptId = 'not-a-receipt'; },
    (x: Fixture) => { x.candidate.distinctLegacyStatementExpense.statementFileId = 'missing'; },
    (x: Fixture) => { x.candidate.distinctLegacyStatementExpense.newStatementDescriptor = ' '; },
    (x: Fixture) => { x.candidate.distinctLegacyStatementExpense.existingStatementDescriptor = ''; },
  ]) { const x = fixture(); mutate(x); reason(x, 'Invalid legacy statement evidence'); }
  const exactOverlap = fixture(); exactOverlap.candidate.sourceIds.push('abcdef0123456789');
  reason(exactOverlap, 'Invalid legacy statement evidence');
  const caseDistinct = fixture(); caseDistinct.candidate.sourceIds.push('ABCDEF0123456789');
  assert.deepEqual(validate(caseDistinct.candidate, caseDistinct.snapshot, 'existing'), { action: 'valid' });
  const malformedUppercase = fixture(); malformedUppercase.candidate.distinctLegacyStatementExpense.existingReceiptId = 'ABCDEF0123456789';
  assert.deepEqual(validate(malformedUppercase.candidate, malformedUppercase.snapshot, 'existing'), { action: 'valid' });
  const sameDescriptors = fixture(); sameDescriptors.candidate.distinctLegacyStatementExpense.newStatementDescriptor = ' ＯＬＤ　ＭＥＲＣＨＡＮＴ ';
  reason(sameDescriptors, 'Invalid legacy statement evidence');
  const wrongPayeeAction = fixture(); reason(wrongPayeeAction, 'Invalid legacy statement evidence', 'create');
});

test('legacy statement expense preserves prior date, snapshot, account, amount and structural guards', async () => {
  validate = await loadPolicy();
  for (const mutate of [
    (x: Fixture) => { x.candidate.distinctLegacyStatementExpense.existingTransaction.date = '2025-2-4'; },
    (x: Fixture) => { x.candidate.distinctLegacyStatementExpense.existingTransaction.date = 0; },
    (x: Fixture) => { x.candidate.distinctLegacyStatementExpense.existingTransaction.date = '2025-02-30'; },
    (x: Fixture) => { x.candidate.distinctLegacyStatementExpense.existingTransaction.account = 'other'; },
    (x: Fixture) => { x.candidate.distinctLegacyStatementExpense.existingTransaction.amount = -601; },
    (x: Fixture) => { x.candidate.distinctLegacyStatementExpense.existingTransaction.imported_id = 'gmail:prior'; },
    (x: Fixture) => { x.candidate.distinctLegacyStatementExpense.existingTransaction.transfer_id = 'transfer'; },
    (x: Fixture) => { x.candidate.distinctLegacyStatementExpense.existingTransaction.is_parent = true; },
    (x: Fixture) => { x.candidate.distinctLegacyStatementExpense.existingTransaction.is_child = true; },
    (x: Fixture) => { x.candidate.distinctLegacyStatementExpense.existingTransaction.parent_id = 'parent'; },
    (x: Fixture) => { x.candidate.distinctLegacyStatementExpense.existingTransaction.subtransactions = [{}]; },
  ]) {
    const x = fixture(); mutate(x);
    x.snapshot.transactions[0] = structuredClone(x.candidate.distinctLegacyStatementExpense.existingTransaction);
    reason(x, 'Conflicting legacy statement expense');
  }
  const sameDay = fixture(); sameDay.candidate.date = '2025-12-07';
  reason(sameDay, 'Conflicting legacy statement expense');
  const nearbyDate = fixture();
  nearbyDate.snapshot.transactions[0].date = '2025-12-12';
  nearbyDate.candidate.distinctLegacyStatementExpense.existingTransaction.date = '2025-12-12';
  assert.deepEqual(validate(nearbyDate.candidate, nearbyDate.snapshot, 'existing'), { action: 'valid' });
  const absent = fixture(); absent.snapshot.transactions = [];
  reason(absent, 'Conflicting legacy statement expense');
});

test('legacy statement expense requires a different existing ordinary prior payee', async () => {
  validate = await loadPolicy();
  for (const payees of [[], [{ id: 'prior-payee', transfer_acct: 'account' }], [{ id: 'prior-payee', name: '' }]]) {
    const x = fixture(); x.snapshot.payees = payees;
    reason(x, 'Conflicting legacy statement expense');
  }
  const sameMerchant = fixture(); sameMerchant.snapshot.payees[0].name = ' new shop ';
  reason(sameMerchant, 'Conflicting legacy statement expense');
});

test('legacy statement policy adds no current-date or candidate-descriptor guard', async () => {
  validate = await loadPolicy();
  const x = fixture(); x.candidate.date = 'not-a-candidate-date';
  x.candidate.distinctLegacyStatementExpense.newStatementDescriptor = 'Candidate does not have to match descriptor';
  assert.deepEqual(validate(x.candidate, x.snapshot, 'existing'), { action: 'valid' });
});
