import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyRefinancing } from './card-refinancing-policy.ts';

const candidate = () => ({
  cardRefinancing: true, currency: 'CLP', cardAccount: 'card', debtAccountName: 'Debt test',
  openingDate: '2026-01-03', principal: 10_000_000, rateBps: 100,
  interestCategory: 'fees', payeeId: 'bank', contractSourceId: 'abcd1234', sourceKey: 'bank:test:refinance',
  evidence: 'Contract and separate monthly statements; inferred allocation.',
  installments: [
    { number: 1, total: 2, date: '2026-01-19', amount: 1_100_000, principal: 1_000_000,
      interest: 100_000, balance: 9_000_000, days: 30, statementId: 'statement1',
      cutoff: { used: 9_500_000, billed: 500_000, unbilledAdjustment: 0 } },
    { number: 2, total: 2, date: '2026-02-19', amount: 1_100_000, principal: 1_010_000,
      interest: 90_000, balance: 7_990_000, days: 30, statementId: 'statement2',
      cutoff: { used: 8_590_000, billed: 500_000, unbilledAdjustment: 100_000,
        adjustmentStatementId: 'next-statement', adjustmentEvidence: 'One unbilled purchase on the cutoff date.' } },
  ],
});

const snapshot = () => ({
  accounts: [{ id: 'card', name: 'Card', offbudget: false, closed: false }],
  categories: [{ id: 'fees', name: 'Interest & Fees', is_income: false, hidden: false }],
  payees: [{ id: 'to-card', transfer_acct: 'card', name: 'Card' },
    { id: 'bank', name: 'Bank', transfer_acct: null }],
  transactions: [] as Array<{ account?: string; is_child?: boolean; amount?: number; date?: string; imported_id?: string }>,
});

test('preserves the null-candidate assertion metadata and leaves rejected input unchanged', () => {
  const input: unknown = null;
  const before = structuredClone(input);
  assert.throws(() => classifyRefinancing(input, snapshot(), {}), {
    code: 'ERR_ASSERTION', message: 'Invalid or mixed refinancing fields', actual: null, expected: true, operator: '==',
  });
  assert.equal(input, before);
});

test('creates an inferred allocation with exact totals and only the public result fields', () => {
  const result = classifyRefinancing(candidate(), snapshot(), {});
  assert.deepEqual(result, {
    action: 'create', principalRemaining: 7_990_000, totalInterest: 190_000,
    totalBilled: 2_200_000,
    allocation: [
      { number: 1, date: '2026-01-19', amount: 1_100_000, principal: 1_000_000,
        interest: 100_000, balance: 9_000_000, statementId: 'statement1', confidence: 'inferred' },
      { number: 2, date: '2026-02-19', amount: 1_100_000, principal: 1_010_000,
        interest: 90_000, balance: 7_990_000, statementId: 'statement2', confidence: 'inferred' },
    ],
  });
  assert.equal('days' in result.allocation[0]!, false);
  assert.equal('cutoff' in result.allocation[0]!, false);
});

test('rejects unsupported, mixed, incomplete, malformed-source and invalid-date contracts', () => {
  const invalid: Array<[string, (c: ReturnType<typeof candidate>) => void, RegExp]> = [
    ['unsupported currency', c => { c.currency = 'USD'; }, /Unsupported currency/],
    ['mixed root field', c => { Object.assign(c, { unexpected: true }); }, /Invalid or mixed refinancing fields/],
    ['missing root string', c => { c.evidence = ''; }, /Missing evidence/],
    ['malformed contract source', c => { c.contractSourceId = 'not valid'; }, /Invalid contract source/],
    ['malformed source key', c => { c.sourceKey = 'other:key'; }, /Invalid source key/],
    ['invalid account name', c => { c.debtAccountName = 'Debt\nname'; }, /Invalid account name/],
    ['invalid opening date', c => { c.openingDate = '2025-02-30'; }, /Invalid principal or date/],
    ['principal increment', c => { c.principal += 1; }, /Invalid principal or date/],
    ['invalid rate', c => { c.rateBps = 10_001; }, /Invalid rate/],
  ];
  for (const [label, change, error] of invalid) {
    const c = candidate(); change(c);
    const s = snapshot();
    const before = structuredClone({ c, s });
    assert.throws(() => classifyRefinancing(c, s, {}), error, label);
    assert.deepEqual({ c, s }, before, `${label} rejection mutated input`);
  }
});

test('requires an available card, expense category, bank payee and unique card transfer payee', () => {
  const unavailableCard = snapshot(); unavailableCard.accounts[0]!.closed = true;
  assert.throws(() => classifyRefinancing(candidate(), unavailableCard, {}), /Card unavailable/);
  const income = snapshot(); income.categories[0]!.is_income = true;
  assert.throws(() => classifyRefinancing(candidate(), income, {}), /Interest category unavailable/);
  const transferBank = snapshot(); transferBank.payees[1]!.transfer_acct = 'other';
  assert.throws(() => classifyRefinancing(candidate(), transferBank, {}), /Bank payee unavailable/);
  const ambiguousCard = snapshot(); ambiguousCard.payees.push({ id: 'also-card', transfer_acct: 'card', name: 'Card duplicate' });
  assert.throws(() => classifyRefinancing(candidate(), ambiguousCard, {}), /Card transfer payee missing or ambiguous/);
});

test('validates installment bounds, exact sequence, statements, dates, increments and cutoff evidence', () => {
  const cases: Array<[string, (c: ReturnType<typeof candidate>) => void, RegExp]> = [
    ['empty installments', c => { c.installments = []; }, /Invalid installments/],
    ['too many installments', c => { c.installments = Array.from({ length: 121 }, (_, n) => ({ ...c.installments[0]!, number: n + 1 })); }, /Invalid installments/],
    ['wrong installment number', c => { c.installments[0]!.number = 2; }, /Invalid installment sequence/],
    ['wrong total', c => { c.installments[1]!.total = 3; }, /Invalid installment sequence/],
    ['non-increasing date', c => { c.installments[0]!.date = c.openingDate; }, /Invalid installment date/],
    ['invalid calendar date', c => { c.installments[0]!.date = '2025-02-30'; }, /Invalid installment date/],
    ['duplicate statement', c => { c.installments[1]!.statementId = c.installments[0]!.statementId; }, /Invalid or duplicate statement/],
    ['non-100 amount', c => { c.installments[0]!.amount += 1; }, /Invalid amount/],
    ['missing adjustment statement', c => { delete c.installments[1]!.cutoff.adjustmentStatementId; }, /Missing cutoff adjustment statement/],
    ['missing adjustment evidence', c => { delete c.installments[1]!.cutoff.adjustmentEvidence; }, /Missing cutoff adjustment evidence/],
    ['unexpected adjustment evidence', c => { c.installments[0]!.cutoff.adjustmentEvidence = 'unexpected'; }, /Unexpected cutoff adjustment evidence/],
    ['invalid days', c => { c.installments[0]!.days = 63; }, /Invalid interest period/],
    ['interest rounding mismatch', c => { c.installments[0]!.interest += 100; }, /Interest does not match/],
    ['allocation mismatch', c => { c.installments[0]!.principal += 100; }, /Installment allocation mismatch/],
    ['balance mismatch', c => { c.installments[0]!.balance += 100; }, /Principal balance mismatch/],
    ['cutoff mismatch', c => { c.installments[0]!.cutoff.used += 100; }, /Cutoff balance mismatch/],
  ];
  for (const [label, change, error] of cases) {
    const c = candidate(); change(c);
    assert.throws(() => classifyRefinancing(c, snapshot(), {}), error, label);
  }
  const skippedMonth = candidate(); skippedMonth.installments[1]!.date = '2026-03-19';
  assert.throws(() => classifyRefinancing(skippedMonth, snapshot(), {}), /Nonconsecutive billing month/);
});

test('uses BigInt half-up rounding and rejects overflow in the accumulated interest total', () => {
  const halfUp = candidate();
  halfUp.principal = 10_000;
  halfUp.rateBps = 100;
  halfUp.installments = [{ number: 1, total: 1, date: '2026-02-03', amount: 10_100,
    principal: 10_000, interest: 100, balance: 0, days: 15, statementId: 'half-up',
    cutoff: { used: 0, billed: 0, unbilledAdjustment: 0 } }];
  assert.equal(classifyRefinancing(halfUp, snapshot(), {}).action, 'create');
  const belowHalf = structuredClone(halfUp);
  belowHalf.rateBps = 99;
  belowHalf.installments[0]!.amount = 10_000;
  belowHalf.installments[0]!.interest = 0;
  assert.equal(classifyRefinancing(belowHalf, snapshot(), {}).action, 'create');

  const overflow = candidate();
  overflow.principal = 9_007_199_254_740_900;
  overflow.rateBps = 5_000;
  overflow.installments = [
    [4_503_599_627_370_500, '2026-02-03'],
    [4_503_599_627_370_400, '2026-03-03'],
    [4_503_599_627_370_400, '2026-04-03'],
  ].map(([interest, date], index) => {
    const principal = 100;
    const balance = overflow.principal - principal * (index + 1);
    return { number: index + 1, total: 3, date: date as string, amount: (interest as number) + principal,
      principal, interest: interest as number, balance, days: 30, statementId: `overflow${index + 1}`,
      cutoff: { used: balance, billed: 0, unbilledAdjustment: 0 } };
  });
  assert.throws(() => classifyRefinancing(overflow, snapshot(), {}), { message: 'Interest total overflow' });
});

test('review precedence is audit, normalized debt name, source prefix, then nearby transactions', () => {
  const c = candidate();
  const audited = { cardRefinancings: { [c.sourceKey]: { status: 'pending' } } };
  const both = snapshot(); both.accounts.push({ id: 'debt', name: '  debt   TEST ', closed: false, offbudget: false });
  assert.deepEqual(classifyRefinancing(c, both, audited), {
    action: 'review', reason: 'Existing refinancing audit requires verification or recovery',
  });
  const named = snapshot(); named.accounts.push({ id: 'debt', name: '  debt   TEST ', closed: false, offbudget: false });
  const namedResult = classifyRefinancing(c, named, {});
  assert.equal(namedResult.action, 'review');
  if (namedResult.action === 'review') assert.equal(namedResult.reason, 'Debt account exists without matching audit');
  const sourced = snapshot(); sourced.transactions.push({ imported_id: `${c.sourceKey}:opening` });
  const sourcedResult = classifyRefinancing(c, sourced, {});
  assert.equal(sourcedResult.action, 'review');
  if (sourcedResult.action === 'review') assert.equal(sourcedResult.reason, 'Partial refinancing sources exist without matching audit');
  const nearby = snapshot(); nearby.transactions.push({ account: 'card', amount: c.principal, date: '2025-12-30', is_child: false });
  const nearbyResult = classifyRefinancing(c, nearby, {});
  assert.equal(nearbyResult.action, 'review');
  if (nearbyResult.action === 'review') assert.equal(nearbyResult.reason, 'Potential existing refinancing transaction');
  const outsideWindow = snapshot(); outsideWindow.transactions.push({ account: 'card', amount: c.principal, date: '2025-12-29', is_child: false });
  assert.equal(classifyRefinancing(c, outsideWindow, {}).action, 'create');
});
