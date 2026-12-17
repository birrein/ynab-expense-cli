import assert from 'node:assert/strict';
import test from 'node:test';

type TestTransferRow = {
  [key: string]: unknown;
  id: string;
  account: string;
  date: string;
  amount: number;
  payee: string;
  category: string | null;
  transfer_id: string;
  imported_id: string | null;
  notes: string | null;
};

type TestEvidence = {
  [key: string]: unknown;
  statementFileId: string;
  recipientFileId: string;
  priorOrigin: TestTransferRow;
  priorDestination: TestTransferRow;
  priorStatementDescriptor: string;
  newStatementDescriptor: string;
  evidence: string;
  priorSource?: unknown;
};

type TestCandidate = {
  [key: string]: unknown;
  type: string;
  currency: string;
  account: string;
  destination: string;
  date: string;
  amount: number;
  sourceId: string;
  sourceIds: string[];
  driveFileIds: unknown[];
  distinctSameOriginTransfer: TestEvidence;
};

type TestSnapshot = {
  accounts: Array<{ id: string; closed: boolean; offbudget: boolean }>;
  payees: Array<{ id: string; transfer_acct: string }>;
  transactions: TestTransferRow[];
};

type TestCandidateBase = Pick<
  TestCandidate,
  'type' | 'currency' | 'account' | 'destination' | 'date' | 'amount' | 'sourceId' | 'sourceIds' | 'driveFileIds'
>;

const candidate: TestCandidateBase = {
  type: 'transfer', currency: 'CLP', account: 'origin', destination: 'destination', date: '2026-09-01', amount: -50000,
  sourceId: 'bank:new', sourceIds: ['abc'], driveFileIds: ['statement1', 'recipient1'],
};

const pair = (): { c: TestCandidate; s: TestSnapshot; d: TestEvidence } => {
  const prior = {
    id: 'prior-origin', account: 'origin', date: candidate.date, amount: candidate.amount, payee: 'to-other',
    category: null, transfer_id: 'prior-destination', imported_id: null, notes: null,
  };
  const leg = {
    id: 'prior-destination', account: 'other', date: candidate.date, amount: -candidate.amount, payee: 'to-origin',
    category: null, transfer_id: 'prior-origin', imported_id: null, notes: null,
  };
  const snapshot = {
    accounts: [
      { id: 'origin', closed: false, offbudget: false },
      { id: 'destination', closed: false, offbudget: false },
      { id: 'other', closed: false, offbudget: false },
      { id: 'closed', closed: true, offbudget: false },
      { id: 'offbudget', closed: false, offbudget: true },
    ],
    payees: [
      { id: 'to-origin', transfer_acct: 'origin' },
      { id: 'to-destination', transfer_acct: 'destination' },
      { id: 'to-other', transfer_acct: 'other' },
    ],
    transactions: [prior, leg],
  };
  const evidence = {
    statementFileId: 'statement1', recipientFileId: 'recipient1', priorOrigin: structuredClone(prior),
    priorDestination: structuredClone(leg), priorStatementDescriptor: 'MACH Webpay',
    newStatementDescriptor: 'Mercado Pago', evidence: 'Two separate rows verified against the recipient report.',
  };
  return { c: { ...candidate, distinctSameOriginTransfer: evidence }, s: snapshot, d: evidence };
};

const active = (snapshot: ReturnType<typeof pair>['s']) => (id: unknown): boolean =>
  snapshot.accounts.some(account => account.id === id && !account.closed && !account.offbudget);

const validate = async () => (await import('./cashflow-same-origin-transfer-policy.ts')).validateDistinctSameOriginTransfer;

test('same-origin evidence validates exact evidence shape, date window, historical live pair and payee/account guards', async () => {
  const check = await validate();
  const { c, s } = pair();
  const ledger = {};
  const before = structuredClone({ c, s, ledger });
  assert.deepEqual(check(c, s, ledger, active(s)), { action: 'valid' });
  assert.deepEqual({ c, s, ledger }, before);

  for (const patch of [
    { date: '2026-09-06' }, { date: '2026-08-27' }, { date: '2026-02-30' },
  ]) {
    const x = pair();
    x.c.date = patch.date;
    assert.deepEqual(check(x.c, x.s, {}, active(x.s)), { action: 'review', reason: 'Conflicting same-origin historical transfer' });
  }

  for (const mutate of [
    ({ c }: ReturnType<typeof pair>) => { c.type = 'expense'; },
    ({ d }: ReturnType<typeof pair>) => { delete (d as Record<string, unknown>).statementFileId; },
    ({ d }: ReturnType<typeof pair>) => { (d as Record<string, unknown>).extra = true; },
    ({ d }: ReturnType<typeof pair>) => { (d as Record<string, unknown>).recipientFileId = 'statement1'; },
    ({ c }: ReturnType<typeof pair>) => { c.driveFileIds = ['statement1']; },
    ({ d }: ReturnType<typeof pair>) => { (d as Record<string, unknown>).evidence = '  '; },
    ({ d }: ReturnType<typeof pair>) => { (d as Record<string, unknown>).priorStatementDescriptor = ' '; },
    ({ d }: ReturnType<typeof pair>) => { (d as Record<string, unknown>).newStatementDescriptor = 'ＭＡＣＨ　ＷＥＢＰＡＹ'; },
  ]) {
    const x = pair(); mutate(x);
    assert.deepEqual(check(x.c, x.s, {}, active(x.s)), { action: 'review', reason: 'Invalid same-origin transfer evidence' });
  }

  for (const mutate of [
    ({ s }: ReturnType<typeof pair>) => { s.transactions[0].amount++; },
    ({ s }: ReturnType<typeof pair>) => { s.transactions[1].transfer_id = 'wrong'; },
    ({ s }: ReturnType<typeof pair>) => { s.transactions[0].payee = 'wrong'; },
    ({ s }: ReturnType<typeof pair>) => { s.transactions[1].account = 'destination'; },
    ({ s }: ReturnType<typeof pair>) => { s.transactions[1].date = '2026-08-31'; },
    ({ s }: ReturnType<typeof pair>) => { s.payees.push({ id: 'duplicate-other', transfer_acct: 'other' }); },
    ({ s }: ReturnType<typeof pair>) => { s.payees.push({ id: 'duplicate-origin', transfer_acct: 'origin' }); },
    ({ s }: ReturnType<typeof pair>) => { s.transactions[0].category = 'category'; },
    ({ s }: ReturnType<typeof pair>) => { s.transactions[1].is_child = true; },
    ({ s }: ReturnType<typeof pair>) => { s.transactions[0].parent_id = 'parent'; },
    ({ s }: ReturnType<typeof pair>) => { s.transactions[1].subtransactions = [{}]; },
    ({ s }: ReturnType<typeof pair>) => { s.transactions[0].tombstone = true; },
  ]) {
    const x = pair(); mutate(x);
    assert.deepEqual(check(x.c, x.s, {}, active(x.s)), { action: 'review', reason: 'Conflicting same-origin historical transfer' });
  }
});

test('same-origin historical snapshots require deep equality and an active injected account dependency', async () => {
  const check = await validate();
  for (const mutate of [
    ({ c }: ReturnType<typeof pair>) => { (c.distinctSameOriginTransfer as Record<string, any>).priorOrigin.amount++; },
    ({ c }: ReturnType<typeof pair>) => { (c.distinctSameOriginTransfer as Record<string, any>).priorDestination.notes = 'changed'; },
  ]) {
    const x = pair(); mutate(x);
    assert.deepEqual(check(x.c, x.s, {}, active(x.s)), { action: 'review', reason: 'Conflicting same-origin historical transfer' });
  }
  for (const account of ['closed', 'offbudget', 'missing']) {
    const x = pair();
    x.s.transactions[1].account = account;
    (x.c.distinctSameOriginTransfer as Record<string, any>).priorDestination.account = account;
    assert.deepEqual(check(x.c, x.s, {}, active(x.s)), { action: 'review', reason: 'Conflicting same-origin historical transfer' });
  }
});

test('same-origin evidence supports an optional registered priorSource and preserves its exact guards', async () => {
  const check = await validate();
  const x = pair();
  const source = 'bank:prior';
  for (const transaction of x.s.transactions) transaction.notes = `Prior transfer\nhttps://mail.google.com/mail/u/0/#all/def\nsource=${source}`;
  x.s.transactions[0].imported_id = source;
  x.d.priorOrigin = structuredClone(x.s.transactions[0]);
  x.d.priorDestination = structuredClone(x.s.transactions[1]);
  x.d.priorSource = source;
  const ledger: { cashflows: Record<string, Record<string, unknown>> } = { cashflows: { [source]: {
    type: 'transfer', id: 'prior-origin', counterpartId: 'prior-destination', currency: 'CLP', account: 'origin',
    destination: 'other', date: candidate.date, amount: candidate.amount, status: 'registered', backup: '/synthetic/backup',
    verifiedAt: '2026-09-02T00:00:00Z', sourceIds: ['def'],
  } } };
  const before = structuredClone({ c: x.c, s: x.s, ledger });
  assert.deepEqual(check(x.c, x.s, ledger, active(x.s)), { action: 'valid' });
  assert.deepEqual({ c: x.c, s: x.s, ledger }, before);

  for (const mutate of [
    ({ ledger }: typeof before) => { ledger.cashflows[source].status = 'review'; },
    ({ ledger }: typeof before) => { ledger.cashflows[source].verifiedAt = null; },
    ({ ledger }: typeof before) => { ledger.cashflows[source].backup = ''; },
    ({ ledger }: typeof before) => { ledger.cashflows[source].id = 'other'; },
    ({ ledger }: typeof before) => { ledger.cashflows[source].counterpartId = 'other'; },
    ({ ledger }: typeof before) => { ledger.cashflows[source].destination = 'destination'; },
    ({ ledger }: typeof before) => { ledger.cashflows[source].sourceIds = []; },
    ({ ledger }: typeof before) => { ledger.cashflows[source].sourceIds = ['bad-id!']; },
    ({ c }: typeof before) => { c.sourceIds = ['def']; },
    ({ c }: typeof before) => { (c.distinctSameOriginTransfer as Record<string, any>).priorSource = c.sourceId; },
    ({ c, s }: typeof before) => { s.transactions[0].notes = 'changed'; (c.distinctSameOriginTransfer as Record<string, any>).priorOrigin.notes = 'changed'; },
    ({ c, s }: typeof before) => { s.transactions[1].imported_id = source; (c.distinctSameOriginTransfer as Record<string, any>).priorDestination.imported_id = source; },
    ({ c }: typeof before) => { (c.distinctSameOriginTransfer as Record<string, any>).priorSource = 42; },
  ]) {
    const bad = structuredClone(before); mutate(bad);
    assert.deepEqual(check(bad.c, bad.s, bad.ledger, active(bad.s)), {
      action: 'review', reason: 'Unverified same-origin prior transfer',
    });
  }

  const missingPrior = pair();
  missingPrior.s.transactions[0].imported_id = 'bank:unexpected';
  assert.deepEqual(check(missingPrior.c, missingPrior.s, {}, active(missingPrior.s)), {
    action: 'review', reason: 'Conflicting same-origin historical transfer',
  });
  const explicitUndefined = pair();
  explicitUndefined.d.priorSource = undefined;
  assert.deepEqual(check(explicitUndefined.c, explicitUndefined.s, {}, active(explicitUndefined.s)), {
    action: 'review', reason: 'Unverified same-origin prior transfer',
  });
});
