import assert from 'node:assert/strict';
import test from 'node:test';

type Row = Record<string, unknown>;
interface SameDayEvidence extends Row {
  priorTransaction: Row;
}
interface Fixture {
  candidate: Row & {
    type: string; currency: string; account: string; date: string; amount: number;
    sourceId: string; sourceIds: string[]; driveFileIds: string[]; payeeName: string;
    distinctSameDayStatementExpense: SameDayEvidence;
  };
  snapshot: { transactions: Row[]; payees: Row[] };
  ledger: { cashflows: Record<string, Row> };
}

const evidence = (x: Fixture): SameDayEvidence => x.candidate.distinctSameDayStatementExpense;
const fixture = (): Fixture => {
  const statementFileId = 'statement1';
  const source = 'bank:prior-source';
  const prior = {
    id: 'prior', account: 'account', date: '2025-08-24', amount: -600000,
    payee: 'prior-payee', category: 'food', imported_id: source,
    notes: `Prior purchase\nhttps://drive.google.com/file/d/${statementFileId}/view\nsource=${source}`,
    transfer_id: null, is_parent: false, is_child: false,
  };
  const candidate: Fixture['candidate'] = {
    type: 'expense', currency: 'CLP', account: 'account', date: prior.date, amount: prior.amount,
    sourceId: 'bank:new-source', sourceIds: [], driveFileIds: [statementFileId], payeeName: 'New Merchant',
    distinctSameDayStatementExpense: {
      statementFileId, priorMerchant: 'Prior Merchant', newMerchant: 'New Merchant',
      priorTransaction: structuredClone(prior), evidence: 'Full statement identifies two distinct merchant rows.',
    },
  };
  return {
    candidate,
    snapshot: { transactions: [prior], payees: [{ id: 'prior-payee', name: 'Prior Merchant' }] },
    ledger: { cashflows: { [source]: {
      type: 'expense', id: prior.id, currency: candidate.currency, account: prior.account,
      date: prior.date, amount: prior.amount, category: prior.category, status: 'registered',
      verifiedAt: '2026-01-01T00:00:00Z', driveFileIds: [statementFileId], sourceIds: [],
    } } },
  };
};

const policy = async () => (await import('./cashflow-same-day-statement-policy.ts')).validateDistinctSameDayStatementExpense;

test('same-day statement evidence preserves the three exact ordered rejection reasons', async () => {
  const validate = await policy();
  const cases: Array<[(x: Fixture) => void, string]> = [
    [x => { x.candidate.type = 'income'; }, 'Invalid same-day statement evidence'],
    [x => { x.candidate.date = '2025-02-30'; }, 'Invalid same-day statement evidence'],
    [x => { evidence(x).extra = true; }, 'Invalid same-day statement evidence'],
    [x => { delete evidence(x).priorMerchant; }, 'Invalid same-day statement evidence'],
    [x => { x.candidate.driveFileIds = []; }, 'Invalid same-day statement evidence'],
    [x => { evidence(x).evidence = '  '; }, 'Invalid same-day statement evidence'],
    [x => { evidence(x).priorMerchant = '  '; }, 'Invalid same-day statement evidence'],
    [x => { evidence(x).newMerchant = 'Other Merchant'; }, 'Invalid same-day statement evidence'],
    [x => { x.candidate.payeeName = 'Prior-Merchant'; evidence(x).newMerchant = 'Prior-Merchant'; }, 'Invalid same-day statement evidence'],
    [x => { x.snapshot.transactions[0].amount = -600001; }, 'Conflicting same-day statement expense'],
    [x => { delete x.ledger.cashflows['bank:prior-source']; }, 'Unverified same-day statement source'],
  ];
  for (const [mutate, reason] of cases) {
    const x = fixture(); mutate(x);
    assert.deepEqual(validate(x.candidate, x.snapshot, x.ledger), { action: 'review', reason });
  }
});

test('same-day evidence keeps exact shape and payee normalization without tightening date semantics', async () => {
  const validate = await policy();
  const x = fixture();
  evidence(x).newMerchant = '  NEW   MERCHANT  ';
  evidence(x).priorMerchant = 'Ｐrior Merchant';
  x.snapshot.payees[0].name = 'Prior Merchant';
  assert.deepEqual(validate(x.candidate, x.snapshot, x.ledger), { action: 'valid' });

  for (const patch of [
    { statementFileId: 'other' },
    { statementFileId: undefined },
  ]) {
    const bad = fixture(); Object.assign(evidence(bad), patch);
    assert.deepEqual(validate(bad.candidate, bad.snapshot, bad.ledger), {
      action: 'review', reason: 'Invalid same-day statement evidence',
    });
  }
  const date = fixture(); date.candidate.date = '2025-2-4';
  assert.throws(() => validate(date.candidate, date.snapshot, date.ledger), RangeError);
  const normalizedCalendarDate = fixture(); normalizedCalendarDate.candidate.date = '2025-02-30';
  assert.deepEqual(validate(normalizedCalendarDate.candidate, normalizedCalendarDate.snapshot, normalizedCalendarDate.ledger), {
    action: 'review', reason: 'Invalid same-day statement evidence',
  });
});

test('same-day prior expense preserves live identity, merchant, same-account/date/amount and raw line guards', async () => {
  const validate = await policy();
  const cases: Array<[(x: Fixture) => void, string]> = [
    [x => { evidence(x).priorTransaction.id = 'missing'; }, 'Conflicting same-day statement expense'],
    [x => { evidence(x).priorTransaction.id = ''; }, 'Conflicting same-day statement expense'],
    [x => { evidence(x).priorTransaction.imported_id = x.candidate.sourceId; }, 'Conflicting same-day statement expense'],
    [x => { evidence(x).priorTransaction.amount = -600001; }, 'Conflicting same-day statement expense'],
    [x => { evidence(x).priorTransaction.account = 'other'; }, 'Conflicting same-day statement expense'],
    [x => { evidence(x).priorTransaction.date = '2025-08-23'; }, 'Conflicting same-day statement expense'],
    [x => { evidence(x).priorTransaction.transfer_id = 'transfer'; }, 'Conflicting same-day statement expense'],
    [x => { evidence(x).priorTransaction.is_parent = true; }, 'Conflicting same-day statement expense'],
    [x => { evidence(x).priorTransaction.is_child = true; }, 'Conflicting same-day statement expense'],
    [x => { evidence(x).priorTransaction.parent_id = 'parent'; }, 'Conflicting same-day statement expense'],
    [x => { evidence(x).priorTransaction.schedule = 'schedule'; }, 'Conflicting same-day statement expense'],
    [x => { evidence(x).priorTransaction.tombstone = true; }, 'Conflicting same-day statement expense'],
    [x => { evidence(x).priorTransaction.subtransactions = [{}]; }, 'Conflicting same-day statement expense'],
    [x => { evidence(x).priorTransaction.imported_id = 'not-bank'; }, 'Conflicting same-day statement expense'],
    [x => { x.snapshot.payees[0].name = 'Different Merchant'; }, 'Conflicting same-day statement expense'],
    [x => { evidence(x).priorTransaction.notes = 'link https://drive.google.com/file/d/statement1/view source=bank:prior-source'; }, 'Conflicting same-day statement expense'],
    [x => { evidence(x).priorTransaction.notes = 'Prior purchase\nhttps://drive.google.com/file/d/statement1/view source=bank:prior-source'; }, 'Conflicting same-day statement expense'],
  ];
  for (const [mutate, reason] of cases) {
    const x = fixture(); mutate(x);
    assert.deepEqual(validate(x.candidate, x.snapshot, x.ledger), { action: 'review', reason });
  }
  const staleLive = fixture(); staleLive.snapshot.transactions[0].notes = 'changed';
  assert.deepEqual(validate(staleLive.candidate, staleLive.snapshot, staleLive.ledger), {
    action: 'review', reason: 'Conflicting same-day statement expense',
  });
});

test('same-day source preserves ledger identity, null-category, allowed status and exact evidence links', async () => {
  const validate = await policy();
  for (const status of ['registered', 'review']) {
    const x = fixture();
    x.ledger.cashflows['bank:prior-source'].status = status;
    assert.deepEqual(validate(x.candidate, x.snapshot, x.ledger), { action: 'valid' });
  }
  const nullCategory = fixture();
  xCategory(nullCategory, null);
  assert.deepEqual(validate(nullCategory.candidate, nullCategory.snapshot, nullCategory.ledger), { action: 'valid' });

  const cases: Array<[(x: Fixture) => void, string]> = [
    [x => { x.ledger.cashflows['bank:prior-source'].type = 'income'; }, 'Unverified same-day statement source'],
    [x => { x.ledger.cashflows['bank:prior-source'].id = 'other'; }, 'Unverified same-day statement source'],
    [x => { x.ledger.cashflows['bank:prior-source'].currency = 'USD'; }, 'Unverified same-day statement source'],
    [x => { x.ledger.cashflows['bank:prior-source'].account = 'other'; }, 'Unverified same-day statement source'],
    [x => { x.ledger.cashflows['bank:prior-source'].date = '2025-08-23'; }, 'Unverified same-day statement source'],
    [x => { x.ledger.cashflows['bank:prior-source'].amount = -600001; }, 'Unverified same-day statement source'],
    [x => { x.ledger.cashflows['bank:prior-source'].category = 'other'; }, 'Unverified same-day statement source'],
    [x => { x.ledger.cashflows['bank:prior-source'].status = 'pending'; }, 'Unverified same-day statement source'],
    [x => { x.ledger.cashflows['bank:prior-source'].verifiedAt = ''; }, 'Unverified same-day statement source'],
    [x => { x.ledger.cashflows['bank:prior-source'].driveFileIds = []; }, 'Unverified same-day statement source'],
    [x => { x.ledger.cashflows['bank:prior-source'].sourceIds = ['abcdef']; x.candidate.sourceIds = ['abcdef']; }, 'Unverified same-day statement source'],
    [x => { x.ledger.cashflows['bank:prior-source'].sourceIds = 'not-an-array'; }, 'Unverified same-day statement source'],
  ];
  for (const [mutate, reason] of cases) {
    const x = fixture(); mutate(x);
    assert.deepEqual(validate(x.candidate, x.snapshot, x.ledger), { action: 'review', reason });
  }
});

function xCategory(x: Fixture, category: unknown): void {
  x.snapshot.transactions[0].category = category;
  x.candidate.distinctSameDayStatementExpense.priorTransaction.category = category;
  x.ledger.cashflows['bank:prior-source'].category = category;
}

test('same-day validator leaves accepted and rejected caller data unchanged and retains raw throw behavior', async () => {
  const validate = await policy();
  for (const rejected of [false, true]) {
    const x = fixture();
    if (rejected) x.ledger.cashflows['bank:prior-source'].status = 'pending';
    const before = structuredClone(x);
    validate(x.candidate, x.snapshot, x.ledger);
    assert.deepEqual(x, before);
  }
  assert.throws(() => validate(null, fixture().snapshot, fixture().ledger), TypeError);
});
