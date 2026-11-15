import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyCashflow, notes, pendingInterestSourceConflict } from './cashflow-policy.ts';
import type { CashflowCandidate } from '../application/cashflow-operations.ts';

const candidate: CashflowCandidate = {
  cashflow: true,
  type: 'expense',
  currency: 'CLP',
  account: 'account',
  date: '2026-01-02',
  amount: -250,
  sourceId: 'bank:row-1',
  sourceIds: ['abcdef0123456789'],
  driveFileIds: ['statement-1'],
  evidence: 'Verified statement evidence',
  notes: 'Groceries',
  category: null,
  categoryReason: 'Items unknown',
  payeeName: 'Market',
};

type Row = Record<string, unknown>;

const snapshot = {
  accounts: [{ id: 'account', closed: false, offbudget: false }],
  transactions: [],
  categories: [],
  payees: [],
};

test('cashflow notes preserve text and ordered source links', () => {
  assert.equal(notes(candidate), [
    'Groceries',
    'Categoría pendiente: Items unknown',
    'https://mail.google.com/mail/u/0/#all/abcdef0123456789',
    'https://drive.google.com/file/d/statement-1/view',
    'source=bank:row-1',
  ].join('\n'));
  assert.equal(notes({ ...candidate, notes: '' }), [
    'Categoría pendiente: Items unknown',
    'https://mail.google.com/mail/u/0/#all/abcdef0123456789',
    'https://drive.google.com/file/d/statement-1/view',
    'source=bank:row-1',
  ].join('\n'));
});

test('pending interest source claims match encoded candidate content', () => {
  const ledger = {
    distinctInterestIntents: {
      pending: { status: 'pending', candidate: { sourceIds: ['abcdef0123456789'] } },
      complete: { status: 'complete', candidate: { sourceId: 'bank:ignored' } },
    },
  };
  assert.equal(pendingInterestSourceConflict({ sourceIds: ['abcdef0123456789'] }, ledger), true);
  assert.equal(pendingInterestSourceConflict({ sourceId: 'bank:ignored' }, ledger), false);
  assert.equal(pendingInterestSourceConflict({ sourceId: 'bank:row-1' }, {}), false);
});

test('native classifier retains default ledger/readback arguments and complete result shape', () => {
  assert.deepEqual(classifyCashflow(candidate, snapshot), {
    action: 'create', payeeAction: 'create', label: 'Actual/Review',
  });
});

test('owned posting audit predicate preserves missing-value equality and ignores unrelated identified origin', () => {
  const audits: Array<[string, Row | null]> = [
    ['null audit', null],
    ['empty audit', {}],
    ['null candidate', { candidate: null }],
    ['empty candidate', { candidate: {} }],
    ['unrelated source without origin', { candidate: { sourceId: 'bank:unrelated' } }],
  ];
  for (const [label, audit] of audits) {
    assert.deepEqual(classifyCashflow(candidate, snapshot, {
      ownedTransferPostingDateCorrections: { audit },
    }), { action: 'review', reason: 'Ambiguous owned posting audit' }, label);
  }
  assert.deepEqual(classifyCashflow(candidate, snapshot, {
    ownedTransferPostingDateCorrections: {
      audit: { candidate: { sourceId: 'bank:unrelated', oldOrigin: { id: 'other-id' } } },
    },
  }), { action: 'create', payeeAction: 'create', label: 'Actual/Review' });
});
