import assert from 'node:assert/strict';
import test from 'node:test';
import { classifySplitInstallmentReplacement } from './split-installment-replacement-policy.ts';
import type { SplitInstallmentLedger } from './split-installment-replacement-policy.ts';

const child = (id: string, amount: number, category: string, notes: string, order: number) => ({
  id, is_parent: false, is_child: true, parent_id: 'original', account: 'card', category, amount,
  payee: 'merchant', notes, date: '2025-08-28', imported_id: null, transfer_id: null,
  sort_order: order, cleared: false, reconciled: false, schedule: null,
});
const fixture = (currency: 'CLP' | 'USD' = 'CLP') => {
  const amounts = currency === 'CLP' ? [-2500000, -200000, -3500000] : [-25000, -2000, -35000];
  const oldParent = {
    id: 'original', is_parent: true, is_child: false, parent_id: null, account: 'card', category: null,
    amount: amounts.reduce((sum, amount) => sum + amount, 0), payee: 'merchant', notes: '#cuotas synthetic purchase',
    date: '2025-08-28', imported_id: null, transfer_id: null, sort_order: 100, cleared: false,
    reconciled: false, schedule: null, subtransactions: [
      child('child-1', amounts[0]!, 'food', 'groceries', 0),
      child('child-2', amounts[1]!, 'food', 'coffee', -1),
      child('child-3', amounts[2]!, 'gear', 'equipment', -2),
    ],
  };
  const rows = currency === 'CLP'
    ? [['2025-09-19', -2066600, [-833300, -66600, -1166700]], ['2025-10-19', -2066600, [-833300, -66700, -1166600]], ['2025-11-19', -2066800, [-833400, -66700, -1166700]]] as const
    : [['2025-09-19', -20666, [-8333, -666, -11667]], ['2025-10-19', -20666, [-8333, -667, -11666]], ['2025-11-19', -20668, [-8334, -667, -11667]]] as const;
  const candidate = {
    historicalSplitInstallmentReplacement: true as const, currency, oldParent,
    purchaseMessageId: 'a1b2c3d4', evidence: 'Synthetic receipt and three bank statements identify the same split purchase.',
    installments: rows.map(([date, amount, allocations], index) => ({
      number: index + 1, date, amount, statementId: `statement_${index + 1}`,
      sourceId: `bank:synthetic:installment:${index + 1}`,
      allocations: allocations.map((allocation, childIndex) => ({ childId: `child-${childIndex + 1}`, amount: allocation })),
    })),
  };
  const snapshot = {
    accounts: [{ id: 'card', closed: false, offbudget: false }],
    payees: [{ id: 'merchant', transfer_acct: null }],
    categories: [{ id: 'food', hidden: false, is_income: false }, { id: 'gear', hidden: false, is_income: false }],
    transactions: [structuredClone(oldParent)], rules: [{ id: 'unchanged-rule' }], schedules: [{ account: 'other', payee: 'other', amount: -1, next_date: '2024-01-01' }], balances: { card: oldParent.amount },
  };
  return { candidate, snapshot };
};
const classify = (candidate: ReturnType<typeof fixture>['candidate'], snapshot: ReturnType<typeof fixture>['snapshot'], ledger: SplitInstallmentLedger = {}, asOf = '2026-11-06') =>
  classifySplitInstallmentReplacement(candidate, snapshot, ledger, asOf);
const canonicalForDiagnostic = (value: unknown): unknown =>
  Array.isArray(value) ? value.map(canonicalForDiagnostic) : value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonicalForDiagnostic((value as Record<string, unknown>)[key])])) : value;
const deepEqualDiagnostic = (actual: unknown, expected: unknown, message: string): string => {
  try { assert.deepEqual(canonicalForDiagnostic(actual), canonicalForDiagnostic(expected), message); }
  catch (error) { assert.ok(error instanceof Error); return error.message; }
  assert.fail('Expected fixture values to differ');
};

test('classifies complete CLP and USD series without changing the literal snapshot', () => {
  for (const currency of ['CLP', 'USD'] as const) {
    const { candidate, snapshot } = fixture(currency); const before = structuredClone(snapshot);
    assert.deepEqual(classify(candidate, snapshot), {
      action: 'replace', id: 'original', allocations: candidate.installments.map(({ number, date, amount, allocations }) => ({ number, date, amount, allocations })),
    });
    assert.deepEqual(snapshot, before);
  }
});

test('rejects candidate shape, receipt, evidence, budget and date errors with original messages', () => {
  const cases: Array<{ mutate(candidate: ReturnType<typeof fixture>['candidate']): void; message: string }> = [
    { mutate(p) { (p as unknown as Record<string, unknown>).extra = true; }, message: 'Unexpected candidate fields' },
    { mutate(p) { p.historicalSplitInstallmentReplacement = false as never; }, message: 'Expected split replacement' },
    { mutate(p) { p.evidence = '  short '; }, message: 'Missing evidence' },
    { mutate(p) { p.purchaseMessageId = 'NOT-HEX'; }, message: 'Invalid receipt' },
    { mutate(p) { p.currency = 'BAD' as never; }, message: 'Invalid currency or date' },
  ];
  for (const item of cases) {
    const { candidate, snapshot } = fixture(); item.mutate(candidate); const before = structuredClone(snapshot);
    const expectedMessage = item.message === 'Unexpected candidate fields'
      ? deepEqualDiagnostic(Object.keys(candidate).sort(), ['historicalSplitInstallmentReplacement', 'currency', 'oldParent', 'purchaseMessageId', 'evidence', 'installments'].sort(), item.message)
      : item.message;
    assert.throws(() => classify(candidate, snapshot), { message: expectedMessage }); assert.deepEqual(snapshot, before);
  }
  const { candidate, snapshot } = fixture();
  assert.throws(() => classify(candidate, snapshot, {}, '2026-02-30'), { message: 'Invalid currency or date' });
});

test('preserves original parent and child identity eligibility and exact totals', () => {
  const cases = [
    (p: ReturnType<typeof fixture>['candidate']) => { p.oldParent.notes = 'purchase'; },
    (p: ReturnType<typeof fixture>['candidate']) => { p.oldParent.cleared = true; },
    (p: ReturnType<typeof fixture>['candidate']) => { (p.oldParent.subtransactions[0] as { transfer_id: unknown }).transfer_id = 'linked'; },
    (p: ReturnType<typeof fixture>['candidate']) => { p.oldParent.subtransactions[1]!.id = 'child-1'; },
    (p: ReturnType<typeof fixture>['candidate']) => { p.oldParent.subtransactions[0]!.amount += 100; },
    (p: ReturnType<typeof fixture>['candidate']) => { p.oldParent.subtransactions[0]!.category = 'hidden'; },
    (p: ReturnType<typeof fixture>['candidate']) => { p.oldParent.subtransactions[0]!.payee = 'transfer-payee'; },
    (p: ReturnType<typeof fixture>['candidate']) => { p.oldParent.subtransactions[1]!.notes = 'groceries'; },
  ];
  for (const mutate of cases) {
    const { candidate, snapshot } = fixture(); mutate(candidate); const before = structuredClone(snapshot);
    assert.throws(() => classify(candidate, snapshot)); assert.deepEqual(snapshot, before);
  }
});

test('rejects installment month, currency-unit, statement/source, allocation, and ownership violations', () => {
  const cases = [
    (p: ReturnType<typeof fixture>['candidate']) => { p.installments.pop(); },
    (p: ReturnType<typeof fixture>['candidate']) => { p.installments[1]!.date = '2025-11-19'; },
    (p: ReturnType<typeof fixture>['candidate']) => { p.installments[2]!.date = '2027-01-19' as typeof p.installments[number]['date']; },
    (p: ReturnType<typeof fixture>['candidate']) => { p.installments[0]!.amount += 100; },
    (p: ReturnType<typeof fixture>['candidate']) => { p.installments[0]!.allocations[0]!.amount += 100; },
    (p: ReturnType<typeof fixture>['candidate']) => { p.installments[1]!.statementId = p.installments[0]!.statementId; },
    (p: ReturnType<typeof fixture>['candidate']) => { p.installments[1]!.sourceId = p.installments[0]!.sourceId; },
    (p: ReturnType<typeof fixture>['candidate']) => { p.installments[0]!.allocations[0]!.childId = 'child-2'; },
  ];
  for (const mutate of cases) {
    const { candidate, snapshot } = fixture(); mutate(candidate); const before = structuredClone(snapshot);
    assert.throws(() => classify(candidate, snapshot)); assert.deepEqual(snapshot, before);
  }
  const clp = fixture(); clp.candidate.installments[0]!.amount += 1;
  assert.throws(() => classify(clp.candidate, clp.snapshot), { message: 'Invalid installment amount' });
});

test('rejects ledger ownership, duplicates, pending audits, and accepts only exact complete audited series', () => {
  const { candidate, snapshot } = fixture();
  assert.throws(() => classify(candidate, snapshot, { records: { source: { transactionId: 'child-1' } } }), { message: 'Original belongs to ledger' });
  assert.throws(() => classify(candidate, snapshot, { cashflows: { source: { id: 'child-2' } } }), { message: 'Original belongs to ledger' });
  assert.throws(() => classify(candidate, snapshot, { historicalSplitInstallmentReplacements: { original: { status: 'pending' } } }), { message: 'Pending replacement requires manual investigation' });
  const duplicate = structuredClone(snapshot); duplicate.transactions.push({ ...structuredClone(candidate.oldParent), id: 'duplicate', date: candidate.installments[0]!.date, amount: candidate.installments[0]!.amount });
  assert.throws(() => classify(candidate, duplicate), { message: 'Possible duplicate installment' });
  const scheduled = structuredClone(snapshot); scheduled.schedules.push({ account: 'card', payee: 'merchant', amount: candidate.installments[0]!.amount, next_date: candidate.installments[0]!.date });
  assert.throws(() => classify(candidate, scheduled), { message: 'Possible duplicate schedule' });
  const audit = { status: 'complete', candidate, backup: '/synthetic/backup', verifiedAt: '2026-11-06T00:00:00.000Z', ids: ['original', 'second', 'third'], transactions: [structuredClone(candidate.oldParent)] };
  const second = { ...structuredClone(candidate.oldParent), id: 'second' }; const third = { ...structuredClone(candidate.oldParent), id: 'third' };
  audit.transactions = [structuredClone(candidate.oldParent), second, third];
  for (const item of [second, third]) snapshot.transactions.push(structuredClone(item));
  assert.deepEqual(classify(candidate, snapshot, { historicalSplitInstallmentReplacements: { original: audit } }), { action: 'existing', id: 'original', ids: audit.ids });
});
