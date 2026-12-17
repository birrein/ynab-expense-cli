import assert from 'node:assert/strict';
import test from 'node:test';

const candidate = {
  cashflow: true,
  type: 'transfer',
  currency: 'CLP',
  account: 'origin',
  destination: 'destination',
  date: '2026-09-01',
  amount: -100,
  sourceId: 'bank:row_1',
  sourceIds: ['abcdef'],
  evidence: 'Verified statement row',
  counterpartyEvidence: 'Verified own-account destination',
  notes: 'Own transfer',
};

const snapshot = (): {
  accounts: Array<{ id: string; closed?: boolean; offbudget?: boolean }>;
  categories: Array<{ id: string; is_income?: boolean; hidden?: boolean }>;
  payees: Array<{ id: string; name?: string; transfer_acct?: string }>;
} => ({
  accounts: [{ id: 'origin', closed: false, offbudget: false }, { id: 'destination', closed: false, offbudget: false }],
  categories: [{ id: 'income', is_income: true }, { id: 'expense', is_income: false }],
  payees: [{ id: 'to-origin', transfer_acct: 'origin' }, { id: 'to-destination', transfer_acct: 'destination' }],
});

test('candidate, required-field, and source identity rejection order stays exact', async () => {
  const { validateCashflowCandidate } = await import('./cashflow-classification-policy.ts');
  const s = snapshot();
  assert.deepEqual(validateCashflowCandidate({ type: '', unknown: true }, s, {}), {
    ok: false, action: { action: 'review', reason: 'Mixed or unknown fields' },
  });
  assert.deepEqual(validateCashflowCandidate({ ...candidate, type: '' }, s, {}), {
    ok: false, action: { action: 'review', reason: 'Missing type' },
  });
  assert.deepEqual(validateCashflowCandidate({ ...candidate, sourceIds: ['abcdef', 'abcdef'] }, s, {}), {
    ok: false, action: { action: 'review', reason: 'Invalid identity or source' },
  });
  assert.deepEqual(validateCashflowCandidate({ ...candidate, driveFileIds: null }, s, {}), {
    ok: false, action: { action: 'review', reason: 'Invalid identity or source' },
  });
});

test('source reservation, active accounts, and transfer account/payee rules retain order', async () => {
  const { validateCashflowCandidate } = await import('./cashflow-classification-policy.ts');
  const s = snapshot();
  const reserved = { marketplaceSaleTransfers: { sale: { status: 'pending', candidate: { settlementSource: candidate.sourceId } } } };
  assert.deepEqual(validateCashflowCandidate({ ...candidate, account: 'closed' }, s, reserved), {
    ok: false, action: { action: 'review', reason: 'Source reserved by marketplace sale transfer' },
  });
  assert.deepEqual(validateCashflowCandidate({ ...candidate, account: 'closed' }, s, {}), {
    ok: false, action: { action: 'review', reason: 'Origin account unavailable' },
  });
  assert.deepEqual(validateCashflowCandidate({ ...candidate, amount: 0 }, s, {}), {
    ok: false, action: { action: 'review', reason: 'Transfer accounts or evidence invalid' },
  });
  const accepted = validateCashflowCandidate(candidate, s, {});
  assert.equal(accepted.ok, true);
  if (accepted.ok) {
    assert.equal(accepted.payeeAction, undefined);
    assert.equal(accepted.isActiveAccount('origin'), true);
    assert.equal(accepted.isActiveAccount('closed'), false);
  }
});

test('type, category, payee and NFKC/en-US normalized matching preserve outcomes', async () => {
  const { validateCashflowCandidate, normalizeCashflowPayee } = await import('./cashflow-classification-policy.ts');
  const s = snapshot();
  const income = { ...candidate, type: 'income', amount: 100, category: 'income', payeeName: 'Employer' };
  delete (income as { destination?: string }).destination;
  assert.deepEqual(validateCashflowCandidate({ ...income, category: 'missing' }, s, {}), {
    ok: false, action: { action: 'review', reason: 'Income category or amount invalid' },
  });
  assert.deepEqual(validateCashflowCandidate({ ...income, payeeName: ' Employer ' }, s, {}), {
    ok: false, action: { action: 'review', reason: 'Invalid payee name' },
  });

  const expense = { ...candidate, type: 'expense', amount: -100, category: 'expense', payeeName: 'Merchant' };
  delete (expense as { destination?: string }).destination;
  const create = validateCashflowCandidate(expense, s, {});
  assert.equal(create.ok, true);
  if (create.ok) assert.equal(create.payeeAction, 'create');
  s.payees.push({ id: 'normalized', name: 'ＭＥＲＣＨＡＮＴ' });
  assert.deepEqual(validateCashflowCandidate(expense, s, {}), {
    ok: false, action: { action: 'review', reason: 'Ambiguous payee name' },
  });
  assert.equal(normalizeCashflowPayee(' Ｍｅｒｃｈａｎｔ　 Name '), 'merchant name');
  assert.equal(normalizeCashflowPayee('I'), 'i');
});

test('exclusive distinct-evidence selection rejects multiple active branches only', async () => {
  const { validateCashflowCandidate } = await import('./cashflow-classification-policy.ts');
  const s = snapshot();
  assert.deepEqual(validateCashflowCandidate({ ...candidate, distinctTransfer: {}, distinctLegacyLineMatch: {} }, s, {}), {
    ok: false, action: { action: 'review', reason: 'Mixed distinct evidence' },
  });
  const one = validateCashflowCandidate({ ...candidate, distinctLegacyLineMatch: {} }, s, {});
  assert.equal(one.ok, true);
  const falseFlags = validateCashflowCandidate({ ...candidate, distinctTransfer: false, distinctLegacyLineMatch: null }, s, {});
  assert.equal(falseFlags.ok, true);
});
