import assert from 'node:assert/strict';
import test from 'node:test';

interface Row extends Record<string, unknown> { id?: unknown; account?: unknown; date?: unknown; amount?: unknown; payee?: unknown; category?: unknown; imported_id?: unknown; notes?: unknown; }
interface MatchRow extends Row { statementFileId: string; transaction: Row }
interface Candidate extends Row {
  type: string; currency: string; account: string; date: string; amount: number; sourceId: string;
  sourceIds: string[]; driveFileIds: string[]; evidence: string; category: string; payeeName: string;
  distinctVerifiedStatementIncome: { evidence: string; matches: MatchRow[] };
}
interface Fixture {
  candidate: Candidate;
  snapshot: { transactions: Row[]; payees: Row[] };
  ledger: { records?: Record<string, Row>; cashflows?: Record<string, Row>; distinctInterestIntents?: Record<string, Row> };
  prior: Row;
  source: string;
}

const fixture = (): Fixture => {
  const source = 'bank:interest:11111111';
  const prior: Row = {
    id: 'prior', account: 'account', date: '2024-09-10', amount: 200, payee: 'interest', category: 'income',
    imported_id: source, notes: `Interest\nhttps://drive.google.com/file/d/statement1/view\nsource=${source}`,
    transfer_id: null, is_parent: false, is_child: false,
  };
  const candidate: Candidate = {
    type: 'income', currency: 'CLP', account: 'account', date: '2024-09-11', amount: 200,
    sourceId: 'bank:interest:22222222', sourceIds: [], driveFileIds: ['statement2'],
    evidence: 'Independent bank and statement evidence reviewed', category: 'income', payeeName: 'Interest',
    distinctVerifiedStatementIncome: {
      evidence: 'Two distinct interest statement rows verified',
      matches: [{ transaction: structuredClone(prior), statementFileId: 'statement1' }],
    },
  };
  return {
    candidate, prior,
    snapshot: { transactions: [prior], payees: [{ id: 'interest', name: 'Interest' }] },
    ledger: { cashflows: { [source]: {
      type: 'income', id: 'prior', currency: 'CLP', account: 'account', date: prior.date,
      amount: 200, category: 'income', status: 'registered', driveFileIds: ['statement1'], verifiedAt: 'verified', sourceIds: [],
    } } },
    source,
  };
};

const policy = async () => (await import('./cashflow-verified-statement-income-policy.ts')).validateDistinctVerifiedStatementIncome;
let validate: Awaited<ReturnType<typeof policy>>;
const rejected = (x: Fixture, reason: string) => assert.deepEqual(
  validate(x.candidate, x.snapshot, x.ledger, null), { action: 'review', reason },
);

test('verified statement income preserves ordered candidate and ownership reasons', async () => {
  validate = await policy();
  const invalid = fixture(); invalid.candidate.distinctVerifiedStatementIncome.evidence = 'short';
  rejected(invalid, 'Invalid distinct statement income evidence');
  const badDate = fixture(); badDate.candidate.date = '2024-02-30';
  rejected(badDate, 'Invalid statement income date');
  const noPayee = fixture(); noPayee.snapshot.payees = [];
  rejected(noPayee, 'Statement income needs an existing payee');
  const pending = fixture();
  pending.ledger.distinctInterestIntents = { [pending.candidate.sourceId]: { status: 'pending', candidate: {} } };
  rejected(pending, 'Pending interest intent requires investigation');
  const missingAudit = fixture(); missingAudit.snapshot.transactions.push({ ...missingAudit.prior, id: 'unowned', imported_id: missingAudit.candidate.sourceId });
  rejected(missingAudit, 'Existing income source lacks verified audit');
  const changedStructure = fixture();
  const own: Row = { id: 'readback', imported_id: changedStructure.candidate.sourceId, reconciled: true };
  changedStructure.snapshot.transactions.push(own);
  changedStructure.ledger.distinctInterestIntents = {
    [changedStructure.candidate.sourceId]: { status: 'pending', candidate: structuredClone(changedStructure.candidate) },
  };
  assert.deepEqual(validate(changedStructure.candidate, changedStructure.snapshot, changedStructure.ledger, 'readback'),
    { action: 'review', reason: 'Income structure changed' });
  const completed = fixture(); completed.ledger.distinctInterestIntents = { [completed.candidate.sourceId]: { status: 'complete' } };
  rejected(completed, 'Completed interest intent conflicts');
  const invalidIntent = fixture(); invalidIntent.ledger.distinctInterestIntents = { [invalidIntent.candidate.sourceId]: { status: 'other' } };
  rejected(invalidIntent, 'Invalid interest intent');
  const claimedNew = fixture(); claimedNew.ledger.cashflows![claimedNew.candidate.sourceId] = { id: 'other' };
  rejected(claimedNew, 'New income source already claimed');
  const recordOwner = fixture(); recordOwner.ledger.records = { [recordOwner.candidate.sourceId]: { transactionId: 'other' } };
  rejected(recordOwner, 'Income source claimed by record');
  const cashflowOwner = fixture(); cashflowOwner.ledger.cashflows!.other = { sourceIds: [cashflowOwner.candidate.sourceId] };
  rejected(cashflowOwner, 'Income source claimed by cashflow');
  const transactionOwner = fixture();
  transactionOwner.candidate.sourceIds = ['abcdef0123456789'];
  transactionOwner.snapshot.transactions.push({ id: 'other', imported_id: 'gmail:abcdef0123456789' });
  rejected(transactionOwner, 'Income source claimed by transaction');
});

test('verified statement income preserves per-row evidence, ledger and message ownership precedence', async () => {
  validate = await policy();
  const shape = fixture(); shape.candidate.distinctVerifiedStatementIncome.matches[0].statementFileId = 'bad';
  rejected(shape, 'Invalid prior income evidence');
  const exactIdBoundary = fixture();
  exactIdBoundary.candidate.distinctVerifiedStatementIncome.matches[0].statementFileId = 'A_-12345';
  exactIdBoundary.prior.notes = `Interés — depósito\nhttps://drive.google.com/file/d/A_-12345/view\nsource=${exactIdBoundary.source}`;
  exactIdBoundary.candidate.distinctVerifiedStatementIncome.matches[0].transaction.notes = exactIdBoundary.prior.notes;
  exactIdBoundary.ledger.cashflows![exactIdBoundary.source].driveFileIds = ['A_-12345'];
  assert.deepEqual(validate(exactIdBoundary.candidate, exactIdBoundary.snapshot, exactIdBoundary.ledger, null), { action: 'valid' });
  const invalidBankId = fixture();
  invalidBankId.prior.imported_id = 'gmail:abcdef';
  invalidBankId.candidate.distinctVerifiedStatementIncome.matches[0].transaction.imported_id = 'gmail:abcdef';
  rejected(invalidBankId, 'Conflicting prior income transaction');
  const transaction = fixture(); transaction.candidate.distinctVerifiedStatementIncome.matches[0].transaction.amount = 1;
  rejected(transaction, 'Conflicting prior income transaction');
  const duplicate = fixture(); duplicate.snapshot.transactions.push({ ...duplicate.prior, id: 'duplicate' });
  rejected(duplicate, 'Prior income source duplicated');
  const recordClaim = fixture(); recordClaim.ledger.records = { [recordClaim.source]: { transactionId: 'other' } };
  rejected(recordClaim, 'Prior source claimed by record');
  const cashflowClaim = fixture(); cashflowClaim.ledger.cashflows!.other = { sourceIds: [cashflowClaim.source] };
  rejected(cashflowClaim, 'Prior source claimed by cashflow');
  const transactionClaim = fixture(); transactionClaim.snapshot.transactions.push({ id: 'other', notes: `source=${transactionClaim.source}` });
  rejected(transactionClaim, 'Prior source claimed by transaction');
  const unverified = fixture(); unverified.ledger.cashflows![unverified.source].status = 'pending';
  rejected(unverified, 'Unverified prior income ledger');
  const sourcesShape = fixture(); sourcesShape.ledger.cashflows![sourcesShape.source].sourceIds = 'not-an-array';
  rejected(sourcesShape, 'Invalid prior income sources');
  const sourceShape = fixture(); sourceShape.ledger.cashflows![sourceShape.source].sourceIds = ['ABC'];
  rejected(sourceShape, 'Invalid prior income source');
  const noLink = fixture(); noLink.ledger.cashflows![noLink.source].sourceIds = ['abcdef0123456789'];
  rejected(noLink, 'Prior income lacks source link');
  const recordOwner = fixture(); recordOwner.ledger.cashflows![recordOwner.source].sourceIds = ['abcdef0123456789'];
  recordOwner.ledger.records = { 'abcdef0123456789': { transactionId: 'other' } };
  recordOwner.prior.notes = `${String(recordOwner.prior.notes)}\nhttps://mail.google.com/mail/u/0/#all/abcdef0123456789`;
  recordOwner.candidate.distinctVerifiedStatementIncome.matches[0].transaction.notes = recordOwner.prior.notes;
  rejected(recordOwner, 'Prior message owned by another record');
  const cashflowOwner = fixture(); cashflowOwner.ledger.cashflows![cashflowOwner.source].sourceIds = ['abcdef0123456789'];
  cashflowOwner.prior.notes = `${String(cashflowOwner.prior.notes)}\nhttps://mail.google.com/mail/u/0/#all/abcdef0123456789`;
  cashflowOwner.candidate.distinctVerifiedStatementIncome.matches[0].transaction.notes = cashflowOwner.prior.notes;
  cashflowOwner.ledger.cashflows!.other = { sourceIds: ['abcdef0123456789'] };
  rejected(cashflowOwner, 'Prior message owned by another cashflow');
  const otherTransaction = fixture(); otherTransaction.ledger.cashflows![otherTransaction.source].sourceIds = ['abcdef0123456789'];
  otherTransaction.prior.notes = `${String(otherTransaction.prior.notes)}\nhttps://mail.google.com/mail/u/0/#all/abcdef0123456789`;
  otherTransaction.candidate.distinctVerifiedStatementIncome.matches[0].transaction.notes = otherTransaction.prior.notes;
  otherTransaction.snapshot.transactions.push({ id: 'other', notes: 'https://mail.google.com/mail/u/0/#all/abcdef0123456789' });
  rejected(otherTransaction, 'Prior message owned by another transaction');
});

test('verified statement income preserves accepted prior reconciled rows, date uniqueness, four-day boundary and immutability', async () => {
  validate = await policy();
  const accepted = fixture();
  accepted.prior.reconciled = true;
  accepted.candidate.distinctVerifiedStatementIncome.matches[0].transaction.reconciled = true;
  const before = structuredClone(accepted);
  assert.deepEqual(validate(accepted.candidate, accepted.snapshot, accepted.ledger, null), { action: 'valid' });
  assert.deepEqual(accepted, before);
  for (const distance of [-4, 4]) {
    const x = fixture();
    x.prior.date = `2024-09-${String(11 + distance).padStart(2, '0')}`;
    x.candidate.distinctVerifiedStatementIncome.matches[0].transaction.date = x.prior.date;
    x.ledger.cashflows![x.source].date = x.prior.date;
    assert.deepEqual(validate(x.candidate, x.snapshot, x.ledger, null), { action: 'valid' });
  }
  const duplicateDate = fixture();
  const second = { ...duplicateDate.prior, id: 'second', imported_id: 'bank:interest:33333333',
    notes: 'Interest\nhttps://drive.google.com/file/d/statement2/view\nsource=bank:interest:33333333' };
  duplicateDate.snapshot.transactions.push(second);
  duplicateDate.ledger.cashflows![String(second.imported_id)] = { ...duplicateDate.ledger.cashflows![duplicateDate.source], id: 'second', date: second.date };
  duplicateDate.candidate.distinctVerifiedStatementIncome.matches.push({ transaction: structuredClone(second), statementFileId: 'statement2' });
  rejected(duplicateDate, 'Conflicting prior income transaction');
});

test('readback id is confined to exact pending-intent recovery and final branch coverage remains separate', async () => {
  validate = await policy();
  const x = fixture();
  x.snapshot.transactions.push({ id: 'readback', imported_id: x.candidate.sourceId });
  x.ledger.distinctInterestIntents = { [x.candidate.sourceId]: { status: 'pending', candidate: structuredClone(x.candidate) } };
  assert.deepEqual(validate(x.candidate, x.snapshot, x.ledger, 'readback'), { action: 'valid' });
  const changed = fixture(); changed.snapshot.transactions.push({ id: 'readback', imported_id: changed.candidate.sourceId });
  changed.ledger.distinctInterestIntents = { [changed.candidate.sourceId]: { status: 'pending', candidate: {} } };
  rejected(changed, 'Pending interest intent requires investigation');
  const uncovered = fixture(); uncovered.snapshot.transactions.push({ id: 'extra', account: 'account', date: '2024-09-11', amount: 200 });
  rejected(uncovered, 'Statement income matches do not cover all conflicts');
});
