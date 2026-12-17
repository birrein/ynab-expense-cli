import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyMarketplaceSaleTransfer, marketplaceSaleIncomeNotes, marketplaceSaleTransferNotes,
  marketplaceSaleTransferPlanHash, marketplaceSourceConflict } from './marketplace-sale-transfer-policy.ts';
import type { MarketplaceSaleTransferCandidate, MarketplaceSaleTransferSnapshot } from './marketplace-sale-transfer-policy.ts';

function fixture(): { candidate: MarketplaceSaleTransferCandidate; snapshot: MarketplaceSaleTransferSnapshot;
  ledger: { records: Record<string, never>; cashflows: Record<string, never> } } {
  const old: MarketplaceSaleTransferCandidate['oldTransaction'] = { id: 'credit', account: 'bank', date: '2024-08-08', amount: 3830000, payee: 'merchant',
    category: 'fees', imported_id: null, notes: 'Sale item', is_parent: false, is_child: false,
    transfer_id: null, reconciled: false, cleared: false, schedule: null };
  const candidate: MarketplaceSaleTransferCandidate = { marketplaceSaleTransfer: true, currency: 'CLP', oldTransaction: old, originAccount: 'wallet',
    settlementDate: '2024-08-07', incomeCategory: 'income', incomePayee: 'merchant',
    settlementSource: 'bank:wallet:sale:83700325849', transferSource: 'bank:wallet:transfer:84773342520',
    saleMessageId: '191014f0697fb67b', transferMessageId: '1913316d96b354a1',
    walletStatementId: 'walletStatement1', bankStatementId: 'bankStatement123', paymentReference: '83700325849',
    evidence: 'Sale and independent account statements confirm settlement and own-account transfer.' };
  const snapshot: MarketplaceSaleTransferSnapshot = { accounts: [{ id: 'wallet', closed: false, offbudget: false }, { id: 'bank', closed: false, offbudget: false }],
    categories: [{ id: 'income', is_income: true, hidden: false }],
    payees: [{ id: 'merchant', name: 'Market' }, { id: 'toWallet', transfer_acct: 'wallet' }, { id: 'toBank', transfer_acct: 'bank' }],
    transactions: [structuredClone(old)], balances: { wallet: 0, bank: 3830000 }, rules: [], schedules: [] };
  return { candidate, snapshot, ledger: { records: {}, cashflows: {} } };
}

test('classifies the historical credit, preserves exact validation precedence, and reserves old sources', () => {
  const { candidate, snapshot, ledger } = fixture();
  const before = structuredClone({ candidate, snapshot, ledger });
  assert.deepEqual(classifyMarketplaceSaleTransfer(candidate, snapshot, ledger),
    { action: 'reconcile', id: 'credit', incomeAmount: 3830000, transferPayee: 'toWallet', destinationPayee: 'toBank' });
  assert.deepEqual({ candidate, snapshot, ledger }, before);
  const invalid = structuredClone(candidate);
  (invalid as { marketplaceSaleTransfer: boolean; currency: string }).marketplaceSaleTransfer = false;
  (invalid as { marketplaceSaleTransfer: boolean; currency: string }).currency = 'INVALID';
  assert.throws(() => classifyMarketplaceSaleTransfer(invalid, snapshot, ledger),
    { name: 'AssertionError', message: 'Expected values to be strictly equal:\n\nfalse !== true\n' });
  for (const status of ['pending', 'complete']) {
    const reserved = { marketplaceSaleTransfers: { credit: { status, candidate } } };
    assert.equal(marketplaceSourceConflict({ sourceIds: [candidate.saleMessageId] }, reserved), true);
  }
  assert.equal(marketplaceSourceConflict({ sourceIds: ['unrelated'] }, ledger), false);
});

test('keeps the expected-plan digest and evidence note formats stable', () => {
  assert.equal(marketplaceSaleTransferPlanHash({ z: 1, a: 2 }, [{ y: 3, x: 4 }], { action: 'reconcile' }),
    '7857687239569259999b50382269cd6c95cecfe108ec9f7475db598b168861e4');
  const { candidate } = fixture();
  assert.equal(marketplaceSaleTransferNotes(candidate), 'Sale item\nhttps://mail.google.com/mail/u/0/#all/1913316d96b354a1'
    + '\nhttps://drive.google.com/file/d/bankStatement123/view\nhttps://drive.google.com/file/d/walletStatement1/view'
    + '\nsource=bank:wallet:transfer:84773342520');
  assert.equal(marketplaceSaleIncomeNotes(candidate), 'Sale and independent account statements confirm settlement and own-account transfer.'
    + '\nhttps://mail.google.com/mail/u/0/#all/191014f0697fb67b\nhttps://drive.google.com/file/d/walletStatement1/view'
    + '\npaymentReference=83700325849\nsource=bank:wallet:sale:83700325849');
});

test('preserves ordered classifier diagnostics and does not mutate rejected inputs', () => {
  const cases: Array<[string, (p: ReturnType<typeof fixture>['candidate'], s: ReturnType<typeof fixture>['snapshot']) => void]> = [
    ['Invalid currency', p => { p.currency = 'BAD'; }],
    ['Invalid accounts, date or amount', p => { p.settlementDate = '2024-08-09'; }],
    ['Not a simple standalone credit', p => { p.oldTransaction.transfer_id = 'other'; }],
    ['Historical note required', p => { p.oldTransaction.notes = '  '; }],
    ['Invalid settlementSource', p => { p.settlementSource = 'bad'; }],
    ['Account unavailable', (_p, s) => { s.accounts[0].closed = true; }],
    ['Income category unavailable', (_p, s) => { s.categories[0].hidden = true; }],
    ['Income payee unavailable', (_p, s) => { s.payees[0].transfer_acct = 'wallet'; }],
    ['Nearby duplicate requires review', (_p, s) => { s.transactions.push({ ...structuredClone(_p.oldTransaction), id: 'near', account: 'wallet', date: '2024-08-07', amount: 3830000 }); }],
  ];
  for (const [message, mutate] of cases) {
    const { candidate, snapshot, ledger } = fixture(); mutate(candidate, snapshot);
    const before = structuredClone({ candidate, snapshot, ledger });
    assert.throws(() => classifyMarketplaceSaleTransfer(candidate, snapshot, ledger), { message });
    assert.deepEqual({ candidate, snapshot, ledger }, before);
  }
});

test('preserves the exact legacy evidence assertion and its 29/30-character boundary', () => {
  const legacyDiagnostic = String.raw`The expression evaluated to a falsy value:

  assert(typeof p.evidence==='string'&&p.evidence.trim().length>=30&&!/[\r\n]/.test(p.evidence))
`;
  const { candidate, snapshot, ledger } = fixture();
  candidate.evidence = 'E'.repeat(29);
  const before = structuredClone({ candidate, snapshot, ledger });
  assert.throws(() => classifyMarketplaceSaleTransfer(candidate, snapshot, ledger), {
    name: 'AssertionError', code: 'ERR_ASSERTION', actual: false, expected: true,
    operator: '==', generatedMessage: true, message: legacyDiagnostic,
  });
  assert.deepEqual({ candidate, snapshot, ledger }, before);

  const valid = fixture();
  valid.candidate.evidence = 'E'.repeat(30);
  assert.equal(classifyMarketplaceSaleTransfer(valid.candidate, valid.snapshot, valid.ledger).action, 'reconcile');
  const newline = fixture();
  newline.candidate.evidence = 'E'.repeat(30) + String.fromCharCode(10);
  assert.throws(() => classifyMarketplaceSaleTransfer(newline.candidate, newline.snapshot, newline.ledger), {
    name: 'AssertionError', code: 'ERR_ASSERTION', actual: false, expected: true,
    operator: '==', generatedMessage: true, message: legacyDiagnostic,
  });
});
