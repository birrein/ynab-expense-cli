import assert from 'node:assert/strict';
import test from 'node:test';

const candidate = {
  cashflow: true,
  type: 'expense',
  currency: 'CLP',
  account: 'account',
  date: '2025-12-25',
  amount: -399000,
  sourceId: 'bank:new-row',
  sourceIds: ['abcdef0123456791'],
  driveFileIds: ['statement1'],
  evidence: 'Statement and independent notices inspected.',
  notes: 'Purchase',
  category: null,
  categoryReason: 'Items unknown',
  payeeName: 'New Merchant',
};

const snapshot = (): {
  accounts: Array<Record<string, unknown>>;
  categories: Array<Record<string, unknown>>;
  payees: Array<Record<string, unknown>>;
  transactions: Array<Record<string, unknown>>;
} => ({
  accounts: [{ id: 'account', closed: false, offbudget: false }],
  categories: [{ id: 'expense', is_income: false, hidden: false }],
  payees: [{ id: 'prior-payee', name: 'Prior Merchant' }],
  transactions: [],
});

test('Gmail statement expense validator preserves prior-ledger and source-conflict guards', async () => {
  const { validateDistinctGmailStatementExpense } = await import('./cashflow-statement-evidence-policy.ts');
  const s = snapshot();
  const prior = {
    id: 'prior', account: 'account', date: '2025-12-27', amount: -399000, payee: 'prior-payee', category: 'expense',
    imported_id: 'gmail:abcdef0123456789', notes: 'https://mail.google.com/mail/u/0/#all/abcdef0123456789',
  };
  s.transactions.push(prior);
  const record = {
    transactionId: 'prior', currency: 'CLP', account: 'account', date: prior.date, amount: prior.amount,
    payee: 'Prior Merchant', category: 'expense', sourceIds: ['abcdef0123456789'],
    status: 'registered', verifiedAt: '2026-01-01T00:00:00Z', backup: '/synthetic/backup',
  };
  const ledger = { records: { 'abcdef0123456789': structuredClone(record) } };
  const c = {
    ...candidate,
    distinctGmailStatementExpense: {
      statementFileId: 'statement1', priorTransaction: structuredClone(prior), priorRecord: structuredClone(record),
      priorSourceId: 'abcdef0123456789', priorStatementReference: '291202701708',
      newStatementReference: '261211215024', priorStatementDescriptor: 'Prior Merchant',
      newStatementDescriptor: 'New Merchant', evidence: 'Distinct statement entries inspected.',
    },
  };
  const before = structuredClone({ c, s, ledger });
  assert.deepEqual(validateDistinctGmailStatementExpense(c, s, ledger), { action: 'valid' });
  assert.deepEqual({ c, s, ledger }, before);
  delete (ledger.records as Record<string, unknown>)['abcdef0123456789'];
  assert.deepEqual(validateDistinctGmailStatementExpense(c, s, ledger), {
    action: 'review', reason: 'Gmail prior source conflict',
  });
});

test('statement rows validator preserves exact dated-row identity and duplicate guards', async () => {
  const { validateDistinctStatementRows } = await import('./cashflow-statement-evidence-policy.ts');
  const s = snapshot();
  s.payees.push({ id: 'new-payee', name: 'New Merchant' });
  s.categories.push({ id: 'travel', is_income: false, hidden: false });
  const prior = { id: 'prior-row', account: 'account', date: '2025-12-27', amount: -399000, payee: 'new-payee', category: 'travel' };
  s.transactions.push(prior);
  const c = {
    ...candidate, category: 'travel', payeeName: 'New Merchant',
    distinctStatementRows: {
      statementFileId: 'statement1', statementDescriptor: 'Statement descriptor',
      evidence: 'Distinct dated rows verified.',
      matches: [{ statementDate: prior.date, transaction: structuredClone(prior) }],
    },
  };
  const ledger = {};
  const before = structuredClone({ c, s, ledger });
  assert.deepEqual(validateDistinctStatementRows(c, s, ledger), { action: 'valid' });
  assert.deepEqual({ c, s, ledger }, before);
  s.transactions[0].category = 'changed';
  assert.deepEqual(validateDistinctStatementRows(c, s, ledger), {
    action: 'review', reason: 'Conflicting distinct statement row',
  });
});

test('distinct statement expense validator preserves source evidence and prior transaction guards', async () => {
  const { validateDistinctStatementExpense } = await import('./cashflow-statement-evidence-policy.ts');
  const s = snapshot();
  const prior = {
    id: 'prior', account: 'account', date: '2025-12-24', amount: -399000, payee: 'prior-payee',
    notes: 'https://mail.google.com/mail/u/0/#all/abcdef\nhttps://drive.google.com/file/d/statement1/view',
  };
  s.transactions.push(prior);
  const c = {
    ...candidate,
    distinctStatementExpense: {
      existingId: 'prior', existingSourceId: 'abcdef', statementFileId: 'statement1',
      evidence: 'Separate statement expense receipt verified.',
    },
  };
  const ledger = {};
  const before = structuredClone({ c, s, ledger });
  assert.deepEqual(validateDistinctStatementExpense(c, s, ledger), { action: 'valid' });
  assert.deepEqual({ c, s, ledger }, before);
  s.transactions[0].notes = 'stale';
  assert.deepEqual(validateDistinctStatementExpense(c, s, ledger), {
    action: 'review', reason: 'Conflicting distinct statement expense',
  });
});
