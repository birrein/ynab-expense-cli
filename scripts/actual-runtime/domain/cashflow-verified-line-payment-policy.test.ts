import assert from 'node:assert/strict';
import test from 'node:test';

type Row = { [key: string]: unknown };
type Evidence = {
  [key: string]: unknown;
  statementFileId: string;
  priorSource: string;
  priorOrigin: Row;
  priorDestination: Row;
  priorStatementDescriptor: string;
  newStatementDescriptor: string;
  evidence: string;
};
type Candidate = {
  [key: string]: unknown;
  type: string;
  currency: string;
  account: string;
  destination: string;
  date: string;
  amount: number;
  sourceId: string;
  sourceIds: string[];
  driveFileIds: string[];
  distinctVerifiedLinePayment: Evidence;
};
type Fixture = { c: Candidate; s: { accounts: Row[]; payees: Row[]; transactions: Row[] }; l: { cashflows?: Record<string, Row | null | undefined> } };

const fixture = (): Fixture => {
  const prior = {
    id: 'prior-origin', account: 'bank', date: '2025-01-28', amount: -743600, payee: 'pline',
    category: null, transfer_id: 'prior-dest', imported_id: 'bank:prior-line',
    notes: 'https://drive.google.com/file/d/statement_123/view\nsource=bank:prior-line',
  };
  const leg = {
    id: 'prior-dest', account: 'line', date: '2025-01-28', amount: 743600, payee: 'pbank',
    category: null, transfer_id: 'prior-origin',
  };
  return {
    c: {
      type: 'transfer', currency: 'CLP', account: 'bank', destination: 'line', date: '2025-01-29', amount: -743600,
      sourceId: 'bank:new-line', sourceIds: ['194aeb8bac7da9f9'], driveFileIds: ['statement_123'],
      distinctVerifiedLinePayment: {
        statementFileId: 'statement_123', priorSource: 'bank:prior-line', priorOrigin: structuredClone(prior),
        priorDestination: structuredClone(leg), priorStatementDescriptor: 'Automatic amortization',
        newStatementDescriptor: 'Internet payment', evidence: 'Statement shows two separate repayment rows on different dates.',
      },
    },
    s: {
      accounts: [{ id: 'bank', name: 'Bank' }, { id: 'line', name: 'Línea de Crédito BCH' }],
      payees: [{ id: 'pline', transfer_acct: 'line' }, { id: 'pbank', transfer_acct: 'bank' }],
      transactions: [prior, leg],
    },
    l: { cashflows: { 'bank:prior-line': {
      type: 'transfer', id: prior.id, counterpartId: leg.id, currency: 'CLP', account: 'bank', destination: 'line',
      date: prior.date, amount: prior.amount, status: 'registered', driveFileIds: ['statement_123'], verifiedAt: '2026-01-01',
    } } },
  };
};

const validate = async () => (await import('./cashflow-verified-line-payment-policy.ts')).validateDistinctVerifiedLinePayment;
const invalid = { action: 'review', reason: 'Invalid verified line payment evidence' } as const;
const conflict = { action: 'review', reason: 'Conflicting verified line payment' } as const;
const unverified = { action: 'review', reason: 'Unverified prior line payment' } as const;

test('verified line payment preserves exact evidence precedence, inclusive four-day window and inputs', async () => {
  const check = await validate();
  const x = fixture();
  const before = structuredClone(x);
  assert.deepEqual(check(x.c, x.s, x.l), { action: 'valid' });
  assert.deepEqual(x, before);
  const unavailable = fixture();
  unavailable.s.accounts[1].closed = true;
  unavailable.s.accounts[1].offbudget = true;
  assert.deepEqual(check(unavailable.c, unavailable.s, unavailable.l), { action: 'valid' });

  for (const mutate of [
    ({ c }: Fixture) => { c.type = 'expense'; },
    ({ c }: Fixture) => { c.date = '2025-02-30'; },
    ({ c }: Fixture) => { delete (c as Row).driveFileIds; },
    ({ c }: Fixture) => { c.distinctVerifiedLinePayment.statementFileId = 'not-attached'; },
    ({ c }: Fixture) => { c.distinctVerifiedLinePayment.priorSource = c.sourceId; },
    ({ c }: Fixture) => { c.distinctVerifiedLinePayment.priorSource = 'invalid-source'; },
    ({ c }: Fixture) => { c.distinctVerifiedLinePayment.evidence = '  '; },
    ({ c }: Fixture) => { c.distinctVerifiedLinePayment.priorStatementDescriptor = ' '; },
    ({ c }: Fixture) => { c.distinctVerifiedLinePayment.newStatementDescriptor = ' '; },
    ({ c }: Fixture) => { c.distinctVerifiedLinePayment.newStatementDescriptor = 'ＡＵＴＯＭＡＴＩＣ　ＡＭＯＲＴＩＺＡＴＩＯＮ'; },
    ({ c }: Fixture) => { delete (c.distinctVerifiedLinePayment as Row).evidence; },
    ({ c }: Fixture) => { (c.distinctVerifiedLinePayment as Row).extra = true; },
  ]) {
    const bad = fixture();
    mutate(bad);
    assert.deepEqual(check(bad.c, bad.s, bad.l), invalid);
  }

  const invalidBeforePairAndLedger = fixture();
  invalidBeforePairAndLedger.c.distinctVerifiedLinePayment.priorSource = invalidBeforePairAndLedger.c.sourceId;
  invalidBeforePairAndLedger.s.transactions[0].amount = 1;
  const invalidLedger = invalidBeforePairAndLedger.l.cashflows?.['bank:prior-line'];
  if (invalidLedger) invalidLedger.status = 'review';
  assert.deepEqual(check(invalidBeforePairAndLedger.c, invalidBeforePairAndLedger.s, invalidBeforePairAndLedger.l), invalid);

  const conflictBeforeLedger = fixture();
  conflictBeforeLedger.s.transactions[0].amount = 1;
  const conflictingLedger = conflictBeforeLedger.l.cashflows?.['bank:prior-line'];
  if (conflictingLedger) conflictingLedger.status = 'review';
  assert.deepEqual(check(conflictBeforeLedger.c, conflictBeforeLedger.s, conflictBeforeLedger.l), conflict);

  const inclusive = fixture();
  inclusive.c.date = '2025-02-01';
  inclusive.c.distinctVerifiedLinePayment.priorOrigin.date = '2025-01-28';
  inclusive.c.distinctVerifiedLinePayment.priorDestination.date = '2025-01-28';
  inclusive.s.transactions[0].date = '2025-01-28';
  inclusive.s.transactions[1].date = '2025-01-28';
  assert.deepEqual(check(inclusive.c, inclusive.s, inclusive.l), { action: 'valid' });
});

test('verified line payment rejects conflicting live pair, line account and date boundaries', async () => {
  const check = await validate();
  for (const mutate of [
    ({ c }: Fixture) => { c.distinctVerifiedLinePayment.priorOrigin.amount = (c.distinctVerifiedLinePayment.priorOrigin.amount as number) + 1; },
    ({ s }: Fixture) => { s.transactions[0].amount = (s.transactions[0].amount as number) + 1; },
    ({ c }: Fixture) => { c.distinctVerifiedLinePayment.priorDestination.id = 'prior-origin'; },
    ({ s }: Fixture) => { s.transactions[1].transfer_id = 'other'; },
    ({ s }: Fixture) => { s.transactions[0].category = 'category'; },
    ({ s, c }: Fixture) => {
      s.transactions[1].account = 'other';
      c.distinctVerifiedLinePayment.priorDestination = structuredClone(s.transactions[1]);
    },
    ({ s, c }: Fixture) => {
      s.transactions[0].category = 'category';
      c.distinctVerifiedLinePayment.priorOrigin = structuredClone(s.transactions[0]);
    },
    ({ s, c }: Fixture) => {
      s.transactions[1].is_child = true;
      c.distinctVerifiedLinePayment.priorDestination = structuredClone(s.transactions[1]);
    },
    ({ s, c }: Fixture) => {
      s.transactions[0].tombstone = true;
      c.distinctVerifiedLinePayment.priorOrigin = structuredClone(s.transactions[0]);
    },
    ({ s, c }: Fixture) => {
      s.transactions[0].notes = 'Prior payment without source line';
      c.distinctVerifiedLinePayment.priorOrigin = structuredClone(s.transactions[0]);
    },
    ({ s, c }: Fixture) => {
      s.transactions[0].notes = 'Prior payment\nsource=bank:prior-line';
      c.distinctVerifiedLinePayment.priorOrigin = structuredClone(s.transactions[0]);
    },
    ({ s }: Fixture) => { s.accounts[1].name = 'Other account'; },
    ({ s }: Fixture) => { s.payees[0].id = 'wrong'; },
    ({ s }: Fixture) => { s.payees[0].transfer_acct = 'other'; },
    ({ s }: Fixture) => { s.payees[1].transfer_acct = 'other'; },
  ]) {
    const bad = fixture();
    mutate(bad);
    assert.deepEqual(check(bad.c, bad.s, bad.l), conflict);
  }
  for (const date of ['2025-01-29', '2025-01-30', '2025-01-23', '2025-02-30']) {
    const bad = fixture();
    bad.c.distinctVerifiedLinePayment.priorOrigin.date = date;
    bad.c.distinctVerifiedLinePayment.priorDestination.date = date;
    bad.s.transactions[0].date = date;
    bad.s.transactions[1].date = date;
    assert.deepEqual(check(bad.c, bad.s, bad.l), conflict);
  }
});

test('verified line payment requires an exact registered prior cashflow and statement membership', async () => {
  const check = await validate();
  const x = fixture();
  assert.deepEqual(check(x.c, x.s, {}), unverified);
  for (const mutate of [
    ({ l }: Fixture) => { delete l.cashflows?.['bank:prior-line']; },
    ({ l }: Fixture) => { const row = l.cashflows?.['bank:prior-line']; if (row) row.status = 'review'; },
    ({ l }: Fixture) => { const row = l.cashflows?.['bank:prior-line']; if (row) row.type = 'expense'; },
    ({ l }: Fixture) => { const row = l.cashflows?.['bank:prior-line']; if (row) row.id = 'other'; },
    ({ l }: Fixture) => { const row = l.cashflows?.['bank:prior-line']; if (row) row.counterpartId = 'other'; },
    ({ l }: Fixture) => { const row = l.cashflows?.['bank:prior-line']; if (row) row.currency = 'USD'; },
    ({ l }: Fixture) => { const row = l.cashflows?.['bank:prior-line']; if (row) row.account = 'other'; },
    ({ l }: Fixture) => { const row = l.cashflows?.['bank:prior-line']; if (row) row.destination = 'other'; },
    ({ l }: Fixture) => { const row = l.cashflows?.['bank:prior-line']; if (row) row.date = '2025-01-27'; },
    ({ l }: Fixture) => { const row = l.cashflows?.['bank:prior-line']; if (row) row.amount = 1; },
    ({ l }: Fixture) => { const row = l.cashflows?.['bank:prior-line']; if (row) row.verifiedAt = ''; },
    ({ l }: Fixture) => { const row = l.cashflows?.['bank:prior-line']; if (row) row.driveFileIds = []; },
    ({ l }: Fixture) => { const row = l.cashflows?.['bank:prior-line']; if (row) row.driveFileIds = null; },
  ]) {
    const bad = fixture();
    mutate(bad);
    assert.deepEqual(check(bad.c, bad.s, bad.l), unverified);
  }
});
