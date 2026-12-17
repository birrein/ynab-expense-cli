import assert from 'node:assert/strict';
import test from 'node:test';

type Row = { [key: string]: unknown };
type Transaction = Row & {
  id: string; account: string; date: string; amount: number; payee: string | null; category: string | null;
  imported_id: string | null; transfer_id: string | null; notes: string | null;
};
type Evidence = Row & {
  statementFileId: string; priorStatementDate: string; priorReceiptId: string; priorStatementDescriptor: string;
  newStatementDescriptor: string; priorTransaction: Transaction; priorCounterpart: Transaction | null; evidence: string;
};
type Candidate = Row & {
  type: string; currency: string; account: string; destination: string; date: string; amount: number;
  sourceId: string; sourceIds: string[]; driveFileIds: string[]; evidence: string; counterpartyEvidence: string;
  distinctLegacyLineMatch: Evidence;
};
type Snapshot = { accounts: Row[]; payees: Row[]; transactions: Transaction[] };
type Fixture = { c: Candidate; s: Snapshot; l: Row };
type ActiveAccount = (id: unknown) => boolean;

const legacyLineFixture = (payment = false): Fixture => {
  const line = 'line', bank = 'bank', card = 'card';
  const s: Snapshot = {
    accounts: [
      { id: line, name: 'Línea de Crédito BCH', closed: false, offbudget: false },
      { id: bank, name: 'BCH Cta Cte', closed: false, offbudget: false },
      { id: card, name: 'BCH Crédito', closed: false, offbudget: false },
    ],
    payees: [
      { id: 'pline', transfer_acct: line }, { id: 'pbank', transfer_acct: bank },
      { id: 'pcard', transfer_acct: card }, { id: 'market', name: 'Binance' },
    ],
    transactions: [],
  };
  const prior: Transaction = payment
    ? { id: 'old', account: bank, date: '2022-02-07', amount: -50000000, payee: 'pcard', category: null, imported_id: 'financisto-csv-old', transfer_id: 'other', is_parent: false, is_child: false, notes: 'Card payment' }
    : { id: 'old', account: bank, date: '2022-02-08', amount: 50000000, payee: 'market', category: 'income', imported_id: 'financisto-csv-old', transfer_id: null, is_parent: false, is_child: false, notes: 'Sale' };
  const counterpart: Transaction | null = payment
    ? { id: 'other', account: card, date: '2022-02-07', amount: 50000000, payee: 'pbank', category: null, imported_id: 'financisto-csv-other', transfer_id: 'old', is_parent: false, is_child: false, notes: null }
    : null;
  s.transactions.push(structuredClone(prior));
  if (counterpart) s.transactions.push(structuredClone(counterpart));
  const c: Candidate = {
    cashflow: true, type: 'transfer', currency: 'CLP', account: payment ? bank : line,
    destination: payment ? line : bank, date: payment ? '2022-02-11' : '2022-02-10', amount: -50000000,
    sourceId: 'bank:line:123', sourceIds: [], driveFileIds: ['statement_123'],
    evidence: 'Bank statement establishes line movement.', counterpartyEvidence: 'Same statement confirms own-account line.',
    distinctLegacyLineMatch: {
      statementFileId: 'statement_123', priorStatementDate: payment ? '2022-02-08' : '2022-02-09',
      priorReceiptId: '17edb38d6c47943d', priorStatementDescriptor: payment ? 'Card payment' : 'Third party deposit',
      newStatementDescriptor: payment ? 'Line payment' : 'Line draw', priorTransaction: structuredClone(prior),
      priorCounterpart: counterpart && structuredClone(counterpart), evidence: 'Statement and separate receipt identify different bank rows.',
    },
  };
  return { c, s, l: {} };
};

const active = (s: Snapshot): ActiveAccount => id => s.accounts.some(account =>
  account.id === id && account.closed !== true && account.offbudget !== true);
const validate = async () => (await import('./cashflow-legacy-line-policy.ts')).validateDistinctLegacyLineMatch;
const invalid = { action: 'review', reason: 'Invalid legacy line evidence' } as const;
const conflict = { action: 'review', reason: 'Conflicting legacy line match' } as const;
const depositConflict = { action: 'review', reason: 'Conflicting legacy deposit' } as const;
const paymentConflict = { action: 'review', reason: 'Conflicting legacy card payment' } as const;

test('legacy line draw and card payment preserve exact acceptance and do not mutate inputs', async () => {
  const check = await validate();
  for (const payment of [false, true]) {
    const x = legacyLineFixture(payment), before = structuredClone(x);
    assert.deepEqual(check(x.c, x.s, x.l, active(x.s)), { action: 'valid' });
    assert.deepEqual(x, before);
  }
});

test('legacy line evidence preserves exact invalid reason, shape, date, receipt, descriptor and precedence guards', async () => {
  const check = await validate();
  for (const mutate of [
    ({ c }: Fixture) => { c.type = 'expense'; },
    ({ c }: Fixture) => { c.date = '2022-02-30'; },
    ({ c }: Fixture) => { c.driveFileIds = []; },
    ({ c }: Fixture) => { c.distinctLegacyLineMatch.statementFileId = 'other'; },
    ({ c }: Fixture) => { c.distinctLegacyLineMatch.priorReceiptId = 'not-sixteen-hex'; },
    ({ c }: Fixture) => { c.sourceIds = ['17edb38d6c47943d']; },
    ({ c }: Fixture) => { c.distinctLegacyLineMatch.priorStatementDate = c.date; },
    ({ c }: Fixture) => { c.distinctLegacyLineMatch.priorStatementDate = '2022-02-15'; },
    ({ c }: Fixture) => { c.distinctLegacyLineMatch.evidence = ' '; },
    ({ c }: Fixture) => { c.distinctLegacyLineMatch.priorStatementDescriptor = ''; },
    ({ c }: Fixture) => { c.distinctLegacyLineMatch.newStatementDescriptor = ' '; },
    ({ c }: Fixture) => { c.distinctLegacyLineMatch.newStatementDescriptor = 'ＴＨＩＲＤ　ＰＡＲＴＹ　ＤＥＰＯＳＩＴ'; },
    ({ c }: Fixture) => { (c.distinctLegacyLineMatch as Row).extra = true; },
  ]) {
    const x = legacyLineFixture(); mutate(x);
    assert.deepEqual(check(x.c, x.s, x.l, active(x.s)), invalid);
  }
  const ordered = legacyLineFixture();
  ordered.c.distinctLegacyLineMatch.priorReceiptId = 'bad';
  ordered.s.transactions[0].amount++;
  assert.deepEqual(check(ordered.c, ordered.s, ordered.l, active(ordered.s)), invalid);

  for (const offset of [-4, 4]) {
    const edge = legacyLineFixture();
    const center = Date.parse(edge.c.date + 'T00:00:00Z');
    const priorStatementDate = new Date(center + offset * 86400000).toISOString().slice(0, 10);
    const priorDate = new Date(Date.parse(priorStatementDate + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
    edge.c.distinctLegacyLineMatch.priorStatementDate = priorStatementDate;
    edge.c.distinctLegacyLineMatch.priorTransaction.date = priorDate;
    edge.s.transactions[0].date = priorDate;
    assert.deepEqual(check(edge.c, edge.s, edge.l, active(edge.s)), { action: 'valid' });
  }
});

test('legacy line historical match preserves live equality, prior date window and reason precedence', async () => {
  const check = await validate();
  for (const mutate of [
    ({ s }: Fixture) => { s.transactions[0].amount++; },
    ({ c }: Fixture) => { c.distinctLegacyLineMatch.priorTransaction.date = 'not-a-date'; },
    ({ c, s }: Fixture) => {
      c.distinctLegacyLineMatch.priorTransaction.date = '2022-02-11';
      s.transactions[0].date = '2022-02-11';
    },
    ({ c, s }: Fixture) => {
      c.distinctLegacyLineMatch.priorTransaction.date = '2022-02-07';
      s.transactions[0].date = '2022-02-07';
    },
    ({ c }: Fixture) => { c.distinctLegacyLineMatch.priorTransaction.notes = ' '; },
    ({ c }: Fixture) => { c.distinctLegacyLineMatch.priorTransaction.imported_id = 'not-financisto'; },
    ({ c }: Fixture) => { c.account = 'bank'; c.destination = 'bank'; },
  ]) {
    const x = legacyLineFixture(); mutate(x);
    assert.deepEqual(check(x.c, x.s, x.l, active(x.s)), conflict);
  }
  const ordered = legacyLineFixture();
  ordered.c.distinctLegacyLineMatch.priorTransaction.amount++;
  ordered.s.transactions[0].amount++;
  assert.deepEqual(check(ordered.c, ordered.s, ordered.l, active(ordered.s)), depositConflict);

  const inclusive = legacyLineFixture();
  inclusive.c.distinctLegacyLineMatch.priorStatementDate = '2022-02-09';
  inclusive.c.distinctLegacyLineMatch.priorTransaction.date = '2022-02-08';
  assert.deepEqual(check(inclusive.c, inclusive.s, inclusive.l, active(inclusive.s)), { action: 'valid' });
});

test('legacy draw and payment keep their distinct account, amount, counterpart and active-account guards', async () => {
  const check = await validate();
  for (const mutate of [
    ({ c, s }: Fixture) => { c.distinctLegacyLineMatch.priorTransaction.account = 'line'; s.transactions[0].account = 'line'; },
    ({ c, s }: Fixture) => { c.distinctLegacyLineMatch.priorTransaction.amount++; s.transactions[0].amount++; },
    ({ c, s }: Fixture) => { c.distinctLegacyLineMatch.priorTransaction.transfer_id = 'other'; s.transactions[0].transfer_id = 'other'; },
    ({ c, s }: Fixture) => { c.distinctLegacyLineMatch.priorTransaction.payee = null; s.transactions[0].payee = null; },
    ({ c, s }: Fixture) => { c.distinctLegacyLineMatch.priorTransaction.category = null; s.transactions[0].category = null; },
    ({ c }: Fixture) => { c.distinctLegacyLineMatch.priorCounterpart = legacyLineFixture(true).c.distinctLegacyLineMatch.priorCounterpart; },
  ]) {
    const x = legacyLineFixture(); mutate(x);
    assert.deepEqual(check(x.c, x.s, x.l, active(x.s)), depositConflict);
  }
  for (const mutate of [
    ({ c, s }: Fixture) => { c.distinctLegacyLineMatch.priorTransaction.account = 'line'; s.transactions[0].account = 'line'; },
    ({ c, s }: Fixture) => { c.distinctLegacyLineMatch.priorTransaction.amount++; s.transactions[0].amount++; },
    ({ c, s }: Fixture) => { c.distinctLegacyLineMatch.priorTransaction.category = 'category'; s.transactions[0].category = 'category'; },
    ({ c }: Fixture) => { c.distinctLegacyLineMatch.priorCounterpart = null; },
    ({ c }: Fixture) => { c.distinctLegacyLineMatch.priorCounterpart!.account = 'line'; },
    ({ c }: Fixture) => { c.distinctLegacyLineMatch.priorCounterpart!.transfer_id = 'wrong'; },
    ({ c }: Fixture) => { c.distinctLegacyLineMatch.priorCounterpart!.payee = 'wrong'; },
  ]) {
    const x = legacyLineFixture(true); mutate(x);
    assert.deepEqual(check(x.c, x.s, x.l, active(x.s)), paymentConflict);
  }
  const inactive = legacyLineFixture(true);
  const other = inactive.c.distinctLegacyLineMatch.priorCounterpart!.account;
  const account = inactive.s.accounts.find(item => item.id === other);
  if (account) account.closed = true;
  assert.deepEqual(check(inactive.c, inactive.s, inactive.l, active(inactive.s)), paymentConflict);
});

const completedMigration = (): Fixture => {
  const x = legacyLineFixture(true), d = x.c.distinctLegacyLineMatch;
  const oldPrior = structuredClone(d.priorTransaction), oldCounterpart = structuredClone(d.priorCounterpart!);
  x.s.accounts.push({ id: 'newcard', name: 'Main card', closed: false, offbudget: false });
  x.s.payees.push({ id: 'pnewcard', transfer_acct: 'newcard' });
  const newPrior = { ...oldPrior, payee: 'pnewcard' };
  const newCounterpart = { ...oldCounterpart, account: 'newcard' };
  x.s.transactions = [newPrior, newCounterpart,
    { id: 'new-origin', account: 'bank', date: x.c.date, amount: x.c.amount, payee: 'pline', category: null, transfer_id: 'new-destination', imported_id: x.c.sourceId, notes: 'Credit line\nhttps://drive.google.com/file/d/statement_123/view\nsource=bank:line:123' },
    { id: 'new-destination', account: 'line', date: x.c.date, amount: -x.c.amount, payee: 'pbank', category: null, transfer_id: 'new-origin', imported_id: null, notes: null },
  ];
  const mapping = { sourceId: x.c.sourceId, oldPrior, oldCounterpart, newPrior, newCounterpart };
  x.l = {
    cashflows: { [x.c.sourceId]: {
      status: 'registered', verifiedAt: '2026-01-01', id: 'new-origin', counterpartId: 'new-destination',
      type: x.c.type, currency: x.c.currency, account: x.c.account, destination: x.c.destination, date: x.c.date,
      amount: x.c.amount, evidence: x.c.evidence, counterpartyEvidence: x.c.counterpartyEvidence,
      sourceIds: x.c.sourceIds, driveFileIds: x.c.driveFileIds, distinctLegacyLineMatch: structuredClone(d),
    } },
    historicalAccountMigrations: { migration1: {
      status: 'complete', backup: '/synthetic/backup', verifiedAt: '2026-01-01', sourceAccount: 'card',
      destinationAccount: 'newcard', legacyLineMappings: [mapping],
    } },
  };
  return x;
};

test('completed, backed-up and verified historical account migration reuses its exact registered audit and mapping', async () => {
  const check = await validate(), x = completedMigration(), before = structuredClone(x);
  assert.deepEqual(check(x.c, x.s, x.l, active(x.s)), { action: 'valid' });
  assert.deepEqual(x, before);

  for (const mutate of [
    (bad: Fixture) => { ((bad.l.historicalAccountMigrations as Row).migration1 as Row).status = 'pending'; },
    (bad: Fixture) => { ((bad.l.historicalAccountMigrations as Row).migration1 as Row).backup = ''; },
    (bad: Fixture) => { ((bad.l.historicalAccountMigrations as Row).migration1 as Row).verifiedAt = ''; },
    (bad: Fixture) => { ((bad.l.historicalAccountMigrations as Row).migration1 as Row).legacyLineMappings = []; },
    (bad: Fixture) => {
      const migration = (bad.l.historicalAccountMigrations as Row).migration1 as Row;
      const mappings = migration.legacyLineMappings as Row[];
      mappings.push(structuredClone(mappings[0]));
    },
    (bad: Fixture) => { ((bad.l.cashflows as Row)[bad.c.sourceId] as Row).evidence = 'different'; },
    (bad: Fixture) => { ((bad.l.cashflows as Row)[bad.c.sourceId] as Row).id = 'different'; },
  ]) {
    const bad = completedMigration(); mutate(bad);
    assert.deepEqual(check(bad.c, bad.s, bad.l, active(bad.s)), conflict);
  }
});
