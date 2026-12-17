import assert from 'node:assert/strict';
import test from 'node:test';

type Row = Record<string, unknown>;
interface Match extends Row { transaction: Row; statementDescriptor: string }
interface Fixture {
  candidate: Row & {
    type: string; currency: string; account: string; date: string; amount: number;
    sourceId: string; sourceIds: string[]; driveFileIds: string[]; payeeName: string;
    distinctVerifiedStatementMatches: Row & { matches: Match[] };
  };
  snapshot: { transactions: Row[]; payees: Row[] };
  ledger: { cashflows: Record<string, Row> };
}

const evidence = (x: Fixture) => x.candidate.distinctVerifiedStatementMatches;
const fixture = (): Fixture => {
  const statementFileId = 'statement1';
  const transaction = (id: string, date: string, payee: string, category: unknown) => ({
    id, account: 'account', date, amount: -600000, payee, category,
    notes: `https://drive.google.com/file/d/${statementFileId}/view\nsource=bank:${id}`,
    imported_id: `bank:${id}`, transfer_id: null, is_parent: false, is_child: false,
  });
  const first = transaction('old1', '2025-08-21', 'one', 'food');
  const second = transaction('old2', '2025-08-28', 'two', null);
  const candidate: Fixture['candidate'] = {
    type: 'expense', currency: 'CLP', account: 'account', date: '2025-08-24', amount: -600000,
    sourceId: 'bank:new', sourceIds: [], driveFileIds: [statementFileId],
    payeeName: 'Sumup * Los Campos Spa',
    distinctVerifiedStatementMatches: {
      statementFileId, newStatementDescriptor: 'Sumup * Los Campos Spa',
      evidence: 'Three different merchant rows and both verified ledger entries',
      matches: [
        { statementDescriptor: 'Ricuras de San Dieg', transaction: structuredClone(first) },
        { statementDescriptor: 'Rene Moragues', transaction: structuredClone(second) },
      ],
    },
  };
  const audit = (t: Row, status: string) => ({
    type: 'expense', id: t.id, currency: 'CLP', account: 'account', date: t.date,
    amount: -600000, category: t.category, status, driveFileIds: [statementFileId],
    verifiedAt: '2026-01-01T00:00:00Z', sourceIds: [],
  });
  return {
    candidate,
    snapshot: { transactions: [first, second], payees: [
      { id: 'one', name: 'Ricuras de San Diego' }, { id: 'two', name: 'Rene Moragues' },
    ] },
    ledger: { cashflows: { 'bank:old1': audit(first, 'registered'), 'bank:old2': audit(second, 'review') } },
  };
};

const policy = async () => (await import('./cashflow-verified-statement-matches-policy.ts')).validateDistinctVerifiedStatementMatches;
const reason = (x: Fixture, expected: string) => assert.deepEqual(
  validate(x.candidate, x.snapshot, x.ledger), { action: 'review', reason: expected },
);
let validate: Awaited<ReturnType<typeof policy>>;

test('verified statement match policy preserves ordered validation reasons', async () => {
  validate = await policy();
  const invalid = fixture(); invalid.candidate.type = 'income';
  reason(invalid, 'Invalid verified statement match evidence');
  const invalidRow = fixture(); evidence(invalidRow).matches[0] = { transaction: {}, statementDescriptor: 4 } as unknown as Match;
  reason(invalidRow, 'Invalid verified statement row');
  const conflict = fixture(); evidence(conflict).matches[0].transaction.amount = 1;
  reason(conflict, 'Conflicting verified statement row');
  const unverified = fixture(); unverified.ledger.cashflows['bank:old1'].status = 'pending';
  reason(unverified, 'Unverified prior statement source');
});

test('verified statement row validation remains per-row before later row shape checks', async () => {
  validate = await policy();
  const x = fixture();
  x.ledger.cashflows['bank:old1'].status = 'pending';
  evidence(x).matches[1] = { transaction: {}, statementDescriptor: 4 } as unknown as Match;
  reason(x, 'Unverified prior statement source');
});

test('verified statement policy preserves exact shape, date throws, descriptor boundary and sets', async () => {
  validate = await policy();
  const good = fixture();
  assert.deepEqual(validate(good.candidate, good.snapshot, good.ledger), { action: 'valid' });
  const acceptedSamePriorDate = fixture();
  acceptedSamePriorDate.snapshot.transactions[1].date = '2025-08-21';
  evidence(acceptedSamePriorDate).matches[1].transaction.date = '2025-08-21';
  acceptedSamePriorDate.ledger.cashflows['bank:old2'].date = '2025-08-21';
  assert.deepEqual(validate(acceptedSamePriorDate.candidate, acceptedSamePriorDate.snapshot, acceptedSamePriorDate.ledger), { action: 'valid' });
  const shortDescriptor = fixture(); evidence(shortDescriptor).matches[0].statementDescriptor = 'Rene';
  assert.deepEqual(validate(shortDescriptor.candidate, shortDescriptor.snapshot, shortDescriptor.ledger), { action: 'review', reason: 'Conflicting verified statement row' });
  const six = fixture(); evidence(six).matches[0].statementDescriptor = 'Ricura';
  assert.deepEqual(validate(six.candidate, six.snapshot, six.ledger), { action: 'valid' });
  const duplicateDescriptor = fixture(); evidence(duplicateDescriptor).matches[1].statementDescriptor = 'Ricuras de San Dieg';
  assert.deepEqual(validate(duplicateDescriptor.candidate, duplicateDescriptor.snapshot, duplicateDescriptor.ledger), { action: 'review', reason: 'Conflicting verified statement row' });
  const seededDescriptor = fixture();
  seededDescriptor.snapshot.payees[0].name = 'Sumup * Los Campos Spa merchant';
  evidence(seededDescriptor).matches[0].statementDescriptor = 'Sumup * Los Campos Spa';
  assert.deepEqual(validate(seededDescriptor.candidate, seededDescriptor.snapshot, seededDescriptor.ledger), { action: 'review', reason: 'Conflicting verified statement row' });
  const duplicateId = fixture(); evidence(duplicateId).matches[1].transaction = structuredClone(evidence(duplicateId).matches[0].transaction);
  assert.deepEqual(validate(duplicateId.candidate, duplicateId.snapshot, duplicateId.ledger), { action: 'review', reason: 'Conflicting verified statement row' });
  const duplicateSource = fixture(); evidence(duplicateSource).matches[1].transaction.imported_id = 'bank:old1';
  assert.deepEqual(validate(duplicateSource.candidate, duplicateSource.snapshot, duplicateSource.ledger), { action: 'review', reason: 'Conflicting verified statement row' });
  const rangeError = fixture(); rangeError.candidate.date = '2025-2-4';
  assert.throws(() => validate(rangeError.candidate, rangeError.snapshot, rangeError.ledger), RangeError);
});

test('verified statement policy keeps ledger categories and raw input unchanged', async () => {
  validate = await policy();
  for (const status of ['registered', 'review']) {
    const x = fixture(); x.ledger.cashflows['bank:old1'].status = status;
    const before = structuredClone(x);
    assert.deepEqual(validate(x.candidate, x.snapshot, x.ledger), { action: 'valid' });
    assert.deepEqual(x, before);
  }
  const rejected = fixture(); rejected.candidate.sourceIds = ['owned'];
  rejected.ledger.cashflows['bank:old1'].sourceIds = ['owned'];
  const before = structuredClone(rejected);
  assert.deepEqual(validate(rejected.candidate, rejected.snapshot, rejected.ledger), { action: 'review', reason: 'Unverified prior statement source' });
  assert.deepEqual(rejected, before);
  assert.throws(() => validate(null, fixture().snapshot, fixture().ledger), TypeError);
});
