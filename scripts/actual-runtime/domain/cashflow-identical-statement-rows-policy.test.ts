import assert from 'node:assert/strict';
import test from 'node:test';

interface Accounting extends Record<string, unknown> {
  previousBill: number;
  payments: number;
  operations: number;
  financeCharges: number;
  currentBill: number;
}
interface Evidence extends Record<string, unknown> {
  statementFileId: string;
  priorTransaction: Record<string, unknown>;
  rowCount: number;
  priorOrdinal: number;
  newOrdinal: number;
  evidence: string;
  accounting: Accounting;
  otherMerchant?: unknown;
}
interface Fixture {
  candidate: Record<string, unknown> & {
    type: string; amount: number; sourceId: string; sourceIds: string[]; payeeName: string;
    distinctIdenticalStatementRows: Evidence;
  };
  snapshot: { transactions: Array<Record<string, unknown>>; payees: Array<Record<string, unknown>> };
  ledger: { cashflows: Record<string, Record<string, unknown>> };
  payeeAction: 'existing';
}

const evidence = (x: Fixture): Evidence => x.candidate.distinctIdenticalStatementRows;
const otherEvidence = (x: Fixture): Record<string, unknown> => evidence(x).otherMerchant as Record<string, unknown>;
const fixture = (otherMerchant = false): Fixture => {
  const statementFileId = 'statement1';
  const importedId = 'bank:statement:row1of2';
  const prior = {
    id: 'prior', account: 'account', date: '2025-08-24', amount: -400000, payee: 'shop', category: null,
    notes: `https://drive.google.com/file/d/${statementFileId}/view\nsource=${importedId}`,
    imported_id: importedId, transfer_id: null, is_parent: false, is_child: false,
  };
  const transactions = [structuredClone(prior)];
  const payees = [{ id: 'shop', name: 'Shop' }];
  const cashflows: Record<string, Record<string, unknown>> = {
    [importedId]: {
      type: 'expense', id: prior.id, currency: 'CLP', account: prior.account, date: prior.date,
      amount: prior.amount, category: null, status: 'review', driveFileIds: [statementFileId],
      sourceIds: [], verifiedAt: '2026-01-01T00:00:00Z',
    },
  };
  const candidate: Fixture['candidate'] = {
    type: 'expense', currency: 'CLP', account: 'account', date: prior.date, amount: prior.amount,
    sourceId: 'bank:statement:row2of2', sourceIds: [], driveFileIds: [statementFileId],
    payeeName: 'Shop',
    distinctIdenticalStatementRows: {
      statementFileId, priorTransaction: structuredClone(prior), rowCount: 2, priorOrdinal: 1, newOrdinal: 2,
      evidence: 'Two rows corroborated by complete statement totals.',
      accounting: {
        previousBill: 10000000, payments: 2000000, operations: 5000000,
        financeCharges: 100000, currentBill: 13100000,
      },
    },
  };
  if (otherMerchant) {
    const otherId = 'bank:transit';
    const other = {
      id: 'transit-prior', account: 'account', date: prior.date, amount: prior.amount, payee: 'transit', category: null,
      notes: `https://drive.google.com/file/d/${statementFileId}/view\nsource=${otherId}`,
      imported_id: otherId, transfer_id: null, is_parent: false, is_child: false,
    };
    transactions.push(structuredClone(other));
    payees.push({ id: 'transit', name: 'Transit' });
    cashflows[otherId] = {
      type: 'expense', id: other.id, currency: 'CLP', account: other.account, date: other.date,
      amount: other.amount, category: null, status: 'registered', driveFileIds: [statementFileId],
      sourceIds: [], verifiedAt: '2026-01-01T00:00:00Z',
    };
    candidate.distinctIdenticalStatementRows.otherMerchant = {
      priorTransaction: structuredClone(other), priorMerchant: 'Transit',
      evidence: 'The complete statement identifies a separate transit charge.',
    };
  }
  return {
    candidate,
    snapshot: { transactions, payees },
    ledger: { cashflows },
    payeeAction: 'existing' as const,
  };
};

const validate = async () => (await import('./cashflow-identical-statement-rows-policy.ts')).validateDistinctIdenticalStatementRows;

test('identical statement rows preserves the eight exact ordered rejection reasons', async () => {
  const policy = await validate();
  const cases: Array<[(x: Fixture) => void, string]> = [
    [x => { evidence(x).rowCount = 3; }, 'Invalid identical statement rows evidence'],
    [x => { evidence(x).accounting.extra = 1; }, 'Invalid statement accounting'],
    [x => { evidence(x).accounting.currentBill += 1001; }, 'Statement totals do not corroborate two rows'],
    [x => { x.snapshot.transactions[0].amount = (x.snapshot.transactions[0].amount as number) + 1; }, 'Conflicting identical statement row'],
    [x => { delete x.ledger.cashflows['bank:statement:row1of2']; }, 'Unverified identical statement row'],
    [x => { evidence(x).otherMerchant = null; }, 'Invalid other merchant evidence'],
    [x => { otherEvidence(x).priorMerchant = 'Shop'; }, 'Conflicting other merchant row'],
    [x => { x.ledger.cashflows['bank:transit'].status = 'superseded'; }, 'Unverified other merchant row'],
  ];
  for (const [mutate, reason] of cases) {
    const x = fixture(true);
    mutate(x);
    assert.deepEqual(policy(x.candidate, x.snapshot, x.ledger, x.payeeAction), { action: 'review', reason });
  }
});

test('identical statement evidence keeps exact fields, ordinal, payee-action, source and newline checks', async () => {
  const policy = await validate();
  const cases: Array<[(x: Fixture) => void, string]> = [
    [x => { x.candidate.type = 'income'; }, 'Invalid identical statement rows evidence'],
    [x => { evidence(x).extra = true; }, 'Invalid identical statement rows evidence'],
    [x => { evidence(x).priorOrdinal = 2; }, 'Invalid identical statement rows evidence'],
    [x => { evidence(x).newOrdinal = 1; }, 'Invalid identical statement rows evidence'],
    [x => { evidence(x).evidence = '  '; }, 'Invalid identical statement rows evidence'],
    [x => { evidence(x).statementFileId = 'other'; }, 'Invalid identical statement rows evidence'],
    [x => { evidence(x).priorTransaction.notes = 'no links'; }, 'Conflicting identical statement row'],
  ];
  for (const [mutate, reason] of cases) {
    const x = fixture();
    mutate(x);
    assert.deepEqual(policy(x.candidate, x.snapshot, x.ledger, x.payeeAction), { action: 'review', reason });
  }
  const x = fixture();
  assert.deepEqual(policy(x.candidate, x.snapshot, x.ledger, 'create'), {
    action: 'review', reason: 'Invalid identical statement rows evidence',
  });
  assert.deepEqual(policy(x.candidate, x.snapshot, x.ledger, 'existing'), { action: 'valid' });
});

test('statement arithmetic preserves safe integers and inclusive thousand-unit boundaries', async () => {
  const policy = await validate();
  for (const delta of [-1000, 1000]) {
    const x = fixture();
    evidence(x).accounting.currentBill += delta;
    assert.deepEqual(policy(x.candidate, x.snapshot, x.ledger, x.payeeAction), { action: 'valid' });
  }
  for (const field of ['previousBill', 'payments', 'operations', 'financeCharges', 'currentBill']) {
    for (const value of [-1, Number.MAX_SAFE_INTEGER + 1, 1.5]) {
      const x = fixture();
      evidence(x).accounting[field] = value;
      assert.deepEqual(policy(x.candidate, x.snapshot, x.ledger, x.payeeAction), {
        action: 'review', reason: 'Invalid statement accounting',
      });
    }
  }
  const overflow = fixture();
  evidence(overflow).accounting.previousBill = Number.MAX_SAFE_INTEGER;
  evidence(overflow).accounting.payments = 0;
  evidence(overflow).accounting.operations = 1;
  evidence(overflow).accounting.financeCharges = 0;
  evidence(overflow).accounting.currentBill = Number.MAX_SAFE_INTEGER;
  assert.deepEqual(policy(overflow.candidate, overflow.snapshot, overflow.ledger, overflow.payeeAction), {
    action: 'review', reason: 'Statement totals do not corroborate two rows',
  });
  const x = fixture();
  x.candidate.amount = -1000;
  evidence(x).priorTransaction.amount = -1000;
  x.snapshot.transactions[0].amount = -1000;
  x.ledger.cashflows['bank:statement:row1of2'].amount = -1000;
  evidence(x).accounting.operations = 2000;
  evidence(x).accounting.previousBill = 14998000;
  evidence(x).accounting.currentBill = 13100000;
  assert.deepEqual(policy(x.candidate, x.snapshot, x.ledger, x.payeeAction), {
    action: 'review', reason: 'Statement totals do not corroborate two rows',
  });
  x.candidate.amount = -1001;
  evidence(x).priorTransaction.amount = -1001;
  x.snapshot.transactions[0].amount = -1001;
  x.ledger.cashflows['bank:statement:row1of2'].amount = -1001;
  evidence(x).accounting.operations = 2002;
  evidence(x).accounting.previousBill = 14997998;
  assert.deepEqual(policy(x.candidate, x.snapshot, x.ledger, x.payeeAction), { action: 'valid' });
  evidence(x).accounting.operations = 2001;
  assert.deepEqual(policy(x.candidate, x.snapshot, x.ledger, x.payeeAction), {
    action: 'review', reason: 'Statement totals do not corroborate two rows',
  });
});

test('prior and other merchant ledger evidence preserves null-category, status, source-overlap and raw merchant-key guards', async () => {
  const policy = await validate();
  for (const status of ['registered', 'review']) {
    const x = fixture();
    x.ledger.cashflows['bank:statement:row1of2'].status = status;
    x.ledger.cashflows['bank:statement:row1of2'].category = undefined;
    assert.deepEqual(policy(x.candidate, x.snapshot, x.ledger, x.payeeAction), { action: 'valid' });
  }
  const normalizedPayee = fixture();
  normalizedPayee.snapshot.payees[0].name = 'Ｓｈｏｐ';
  assert.deepEqual(policy(normalizedPayee.candidate, normalizedPayee.snapshot, normalizedPayee.ledger, normalizedPayee.payeeAction), { action: 'valid' });
  const otherReview = fixture(true);
  otherReview.ledger.cashflows['bank:transit'].status = 'review';
  assert.deepEqual(policy(otherReview.candidate, otherReview.snapshot, otherReview.ledger, otherReview.payeeAction), { action: 'valid' });
  for (const mutate of [
    (x: Fixture) => { x.ledger.cashflows['bank:statement:row1of2'].status = 'pending'; },
    (x: Fixture) => { x.ledger.cashflows['bank:statement:row1of2'].sourceIds = ['new-source']; x.candidate.sourceIds = ['new-source']; },
  ]) {
    const x = fixture(); mutate(x);
    assert.deepEqual(policy(x.candidate, x.snapshot, x.ledger, x.payeeAction), {
      action: 'review', reason: 'Unverified identical statement row',
    });
  }
  const punctuation = fixture(true);
  punctuation.snapshot.payees[0].name = 'Transit Co';
  punctuation.snapshot.payees[1].name = 'Transit-Co';
  otherEvidence(punctuation).priorMerchant = 'Transit-Co';
  punctuation.candidate.payeeName = 'Transit Co';
  assert.deepEqual(policy(punctuation.candidate, punctuation.snapshot, punctuation.ledger, punctuation.payeeAction), {
    action: 'review', reason: 'Conflicting other merchant row',
  });
  const overlap = fixture(true);
  overlap.ledger.cashflows['bank:transit'].sourceIds = ['new-source'];
  overlap.candidate.sourceIds = ['new-source'];
  assert.deepEqual(policy(overlap.candidate, overlap.snapshot, overlap.ledger, overlap.payeeAction), {
    action: 'review', reason: 'Unverified other merchant row',
  });
  const priorLedgerOverlap = fixture(true);
  priorLedgerOverlap.ledger.cashflows['bank:statement:row1of2'].sourceIds = ['prior-message'];
  priorLedgerOverlap.ledger.cashflows['bank:transit'].sourceIds = ['prior-message'];
  assert.deepEqual(policy(priorLedgerOverlap.candidate, priorLedgerOverlap.snapshot, priorLedgerOverlap.ledger, priorLedgerOverlap.payeeAction), {
    action: 'review', reason: 'Unverified other merchant row',
  });
});

test('identical statement policy does not mutate inputs on acceptance or rejection', async () => {
  const policy = await validate();
  for (const reject of [false, true]) {
    const x = fixture(true);
    if (reject) evidence(x).accounting.currentBill++;
    const before = structuredClone(x);
    policy(x.candidate, x.snapshot, x.ledger, x.payeeAction);
    assert.deepEqual(x, before);
  }
});
