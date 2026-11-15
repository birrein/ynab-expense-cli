import assert from 'node:assert/strict';
import test from 'node:test';

type Row = Record<string, unknown>;
interface Fixture {
  candidate: Row & {
    type: string; date: string; account: string; amount: number; payeeName: string; driveFileIds: string[];
    distinctAnnotatedLegacyRows: Row & { existingTransaction: Row };
  };
  snapshot: { transactions: Row[]; categories: Row[] };
}

const fixture = (): Fixture => {
  const prior: Row = {
    id: 'prior', account: 'account', date: '2025-12-07', amount: -600,
    payee: null, category: 'food', notes: 'Trip purchases', imported_id: null,
  };
  return {
    candidate: {
      type: 'expense', date: '2025-12-11', account: 'account', amount: -600, payeeName: 'Shop',
      driveFileIds: ['statement1'],
      distinctAnnotatedLegacyRows: {
        statementFileId: 'statement1', existingStatementDate: prior.date,
        existingStatementDescriptor: 'Seven Eleven', newStatementDescriptor: 'Shop',
        existingTransaction: structuredClone(prior), evidence: 'Separate statement rows checked.',
      },
    },
    snapshot: { transactions: [prior], categories: [{ id: 'food', is_income: false }] },
  };
};

const loadPolicy = async () => (await import('./cashflow-annotated-legacy-rows-policy.ts')).validateDistinctAnnotatedLegacyRows;
let validate: Awaited<ReturnType<typeof loadPolicy>>;
const reason = (x: Fixture, expected: string, payeeAction: 'existing' | 'create' = 'existing') =>
  assert.deepEqual(validate(x.candidate, x.snapshot, payeeAction), { action: 'review', reason: expected });

test('annotated legacy rows keeps its two exact ordered rejection reasons', async () => {
  validate = await loadPolicy();
  const invalid = fixture(); invalid.candidate.type = 'income';
  reason(invalid, 'Invalid annotated legacy statement evidence');
  const conflicting = fixture(); conflicting.snapshot.transactions[0].notes = '';
  reason(conflicting, 'Conflicting annotated legacy statement expense');
});

test('annotated legacy rows accepts distinct normalized descriptors and leaves inputs unchanged', async () => {
  validate = await loadPolicy();
  const x = fixture();
  const before = structuredClone(x);
  assert.deepEqual(validate(x.candidate, x.snapshot, 'existing'), { action: 'valid' });
  assert.deepEqual(x, before);
  const unicode = fixture();
  unicode.snapshot.transactions[0].notes = 'ซื้อของที่ร้าน';
  unicode.candidate.distinctAnnotatedLegacyRows.existingTransaction = structuredClone(unicode.snapshot.transactions[0]);
  assert.deepEqual(validate(unicode.candidate, unicode.snapshot, 'existing'), { action: 'valid' });
});

test('annotated legacy rows preserves invalid date and raw toISOString RangeError behavior', async () => {
  validate = await loadPolicy();
  const malformed = fixture(); malformed.candidate.date = '2025-2-4';
  assert.throws(() => validate(malformed.candidate, malformed.snapshot, 'existing'), RangeError);
  const invalidCalendarDate = fixture(); invalidCalendarDate.candidate.date = '2025-13-01';
  reason(invalidCalendarDate, 'Invalid annotated legacy statement evidence');
  const overflowCalendarDate = fixture(); overflowCalendarDate.candidate.date = '2025-02-30';
  reason(overflowCalendarDate, 'Invalid annotated legacy statement evidence');
  const rawRangeError = fixture(); rawRangeError.candidate.date = 0 as unknown as string;
  assert.throws(() => validate(rawRangeError.candidate, rawRangeError.snapshot, 'existing'), RangeError);
});

test('annotated legacy rows enforces exact evidence shape, Drive source and descriptor/payee order', async () => {
  validate = await loadPolicy();
  for (const mutate of [
    (x: Fixture) => { x.candidate.distinctAnnotatedLegacyRows.extra = true; },
    (x: Fixture) => { x.candidate.distinctAnnotatedLegacyRows.evidence = ' '; },
    (x: Fixture) => { x.candidate.distinctAnnotatedLegacyRows.statementFileId = 'other'; },
    (x: Fixture) => { x.candidate.distinctAnnotatedLegacyRows.existingStatementDescriptor = ' '; },
    (x: Fixture) => { x.candidate.distinctAnnotatedLegacyRows.newStatementDescriptor = ' '; },
    (x: Fixture) => { x.candidate.distinctAnnotatedLegacyRows.existingStatementDescriptor = ' Shop '; },
    (x: Fixture) => { x.candidate.distinctAnnotatedLegacyRows.newStatementDescriptor = 'Elsewhere'; },
  ]) { const x = fixture(); mutate(x); reason(x, 'Invalid annotated legacy statement evidence'); }
  const wrongPayeeAction = fixture();
  reason(wrongPayeeAction, 'Invalid annotated legacy statement evidence', 'create');
});

test('annotated legacy rows checks snapshot identity, dates, account, amount, payee and category', async () => {
  validate = await loadPolicy();
  for (const mutate of [
    (x: Fixture) => { x.candidate.distinctAnnotatedLegacyRows.existingTransaction.id = 'missing'; },
    (x: Fixture) => { x.candidate.distinctAnnotatedLegacyRows.existingTransaction.date = '2025-12-08'; },
    (x: Fixture) => { x.candidate.distinctAnnotatedLegacyRows.existingStatementDate = '2025-12-07x'; },
    (x: Fixture) => { x.candidate.distinctAnnotatedLegacyRows.existingStatementDate = x.candidate.date; },
    (x: Fixture) => { x.candidate.distinctAnnotatedLegacyRows.existingTransaction.account = 'other'; },
    (x: Fixture) => { x.candidate.distinctAnnotatedLegacyRows.existingTransaction.amount = -601; },
    (x: Fixture) => { x.candidate.distinctAnnotatedLegacyRows.existingTransaction.payee = 'shop'; },
    (x: Fixture) => { x.candidate.distinctAnnotatedLegacyRows.existingTransaction.category = 'missing'; },
  ]) { const x = fixture(); mutate(x); reason(x, 'Conflicting annotated legacy statement expense'); }
  const incomeCategory = fixture(); incomeCategory.snapshot.categories[0].is_income = true;
  reason(incomeCategory, 'Conflicting annotated legacy statement expense');
});

test('annotated legacy rows requires notes with three contiguous Unicode letters and absent legacy flags', async () => {
  validate = await loadPolicy();
  for (const notes of ['', 'A B C', '12!?']) {
    const x = fixture(); x.snapshot.transactions[0].notes = notes;
    x.candidate.distinctAnnotatedLegacyRows.existingTransaction = structuredClone(x.snapshot.transactions[0]);
    reason(x, 'Conflicting annotated legacy statement expense');
  }
  for (const flag of ['imported_id', 'transfer_id', 'is_parent', 'is_child', 'parent_id', 'schedule', 'reconciled', 'tombstone']) {
    const x = fixture(); x.snapshot.transactions[0][flag] = 'present';
    x.candidate.distinctAnnotatedLegacyRows.existingTransaction = structuredClone(x.snapshot.transactions[0]);
    reason(x, 'Conflicting annotated legacy statement expense');
  }
  const childRows = fixture(); childRows.snapshot.transactions[0].subtransactions = [{}];
  childRows.candidate.distinctAnnotatedLegacyRows.existingTransaction = structuredClone(childRows.snapshot.transactions[0]);
  reason(childRows, 'Conflicting annotated legacy statement expense');
});

test('annotated legacy rows requires a string notes value and an existing non-income category', async () => {
  validate = await loadPolicy();
  const noNotes = fixture(); noNotes.snapshot.transactions[0].notes = null;
  noNotes.candidate.distinctAnnotatedLegacyRows.existingTransaction = structuredClone(noNotes.snapshot.transactions[0]);
  reason(noNotes, 'Conflicting annotated legacy statement expense');
  const missingCategory = fixture(); missingCategory.snapshot.categories = [];
  reason(missingCategory, 'Conflicting annotated legacy statement expense');
  assert.throws(() => validate(null, fixture().snapshot, 'existing'), TypeError);
});
