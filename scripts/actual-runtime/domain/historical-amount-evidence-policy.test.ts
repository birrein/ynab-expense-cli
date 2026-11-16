import test from 'node:test';
import assert from 'node:assert/strict';
import { validateImportedAuthorization, validateSubscriptionEvidence } from './historical-amount-evidence-policy.ts';

type Transaction = {
  id: string; account: string; date: string; amount: number; payee: string; category: string;
  notes: string; imported_id: string | null; imported_payee?: string; is_parent: boolean; is_child: boolean;
  parent_id: string | null; transfer_id: string | null; subtransactions: unknown[]; reconciled: boolean;
  cleared: boolean; schedule: string | null;
};
type Snapshot = {
  accounts: Array<{ id: string; closed: boolean; offbudget: boolean }>;
  transactions: Transaction[]; categories: Array<{ id: string }>;
  payees: Array<{ id: string; name: string }>; rules: unknown[]; schedules: unknown[];
  balances: Record<string, number>;
};
type SubscriptionCandidate = {
  historicalExpenseAmountCorrection: true; currency: string; oldTransaction: Transaction; newAmount: number;
  statementId: string; subscriptionEvidence: { previousStatementId: string; noticeId: string; previous: Transaction };
  evidence: string;
};
type ImportedCandidate = {
  historicalExpenseAmountCorrection: true; currency: string; oldTransaction: Transaction; newAmount: number;
  statementId: string; importedAuthorizationEvidence: {
    noticeId: string; orderId: string; finalReceiptId: string; receiptNumber: string;
    goodsAmount: number; serviceAmount: number; legacyMerchant?: string;
  }; evidence: string;
};
type LegacyClassifier = (candidate: unknown, snapshot: unknown, ledger: unknown) => unknown;
const legacyModule: { classifyHistoricalAmount: LegacyClassifier } = await import(new URL('../../actual-historical-amount.mjs', import.meta.url).href);
const classifyHistoricalAmount = legacyModule.classifyHistoricalAmount;

const old: Transaction = {
  id: 'tx', account: 'a', date: '2024-04-17', amount: -176400, payee: 'merchant', category: 'games',
  notes: 'YouTube Premium', imported_id: null, is_parent: false, is_child: false, parent_id: null,
  transfer_id: null, subtransactions: [], reconciled: false, cleared: false, schedule: null,
};
const snapshot = (transactions: Transaction[]): Snapshot => ({
  accounts: [{ id: 'a', closed: false, offbudget: false }], transactions,
  categories: [{ id: 'games' }], payees: [{ id: 'merchant', name: 'YouTube Premium' }],
  rules: [], schedules: [], balances: { a: transactions.reduce((sum, transaction) => sum + transaction.amount, 0) },
});
const subscriptionFixture = (): { candidate: SubscriptionCandidate; snapshot: Snapshot } => {
  const previous = { ...structuredClone(old), id: 'previous', date: '2024-03-17' };
  const candidate: SubscriptionCandidate = {
    historicalExpenseAmountCorrection: true, currency: 'CLP', oldTransaction: structuredClone(old), newAmount: -179800,
    statementId: 'statement_april_123',
    subscriptionEvidence: { previousStatementId: 'statement_march_123', noticeId: '18ef3af339b55f5a', previous },
    evidence: 'Operator reviewed the two bank statements and the subscription service notice.',
  };
  return { candidate, snapshot: snapshot([structuredClone(old), previous]) };
};
const importedFixture = ({ legacy = false }: { legacy?: boolean } = {}): { candidate: ImportedCandidate; snapshot: Snapshot } => {
  const transaction = {
    ...structuredClone(old), date: '2026-07-16', amount: -2661600, cleared: false,
    imported_id: 'YNABEXP:26A194F07760AD947694', notes: legacy
      ? 'PedidosYa Market; alimentos y servicio; source=pedido/boleta/Banco de Chile; source=ynab-expense-cli'
      : 'PedidosYa; boleta 31736738; source=legacy',
    ...(legacy ? { imported_payee: 'PedidosYa' } : {}),
  };
  const candidate: ImportedCandidate = {
    historicalExpenseAmountCorrection: true, currency: 'CLP', oldTransaction: transaction, newAmount: -2653400,
    statementId: 'statement_202607',
    importedAuthorizationEvidence: {
      noticeId: '19f6d527735de0fc', orderId: '19f6d523900fe476', finalReceiptId: '19f6d85763b4aec5',
      receiptNumber: '31736738', goodsAmount: 2528500, serviceAmount: 125000,
      ...(legacy ? { legacyMerchant: 'PedidosYa Market' } : {}),
    },
    evidence: 'Operator read the notice, order, final goods receipt and bank statement for the same transaction.',
  };
  const state = snapshot([structuredClone(transaction)]);
  state.payees = [{ id: 'merchant', name: 'PedidosYa' }];
  return { candidate, snapshot: state };
};
interface AssertionErrorMetadata {
  name: string;
  message: string;
  actual: unknown;
  expected: unknown;
  operator: string;
  code: string;
  generatedMessage: boolean;
}
const errorMetadata = (error: Error): AssertionErrorMetadata => {
  const assertion = error as Error & Partial<AssertionErrorMetadata>;
  return {
    name: assertion.name, message: assertion.message, actual: assertion.actual, expected: assertion.expected,
    operator: assertion.operator ?? '', code: assertion.code ?? '', generatedMessage: assertion.generatedMessage ?? false,
  };
};
const expectNativeError = (validate: () => void, metadata: AssertionErrorMetadata) => {
  let error: unknown;
  try { validate(); } catch (caught) { error = caught; }
  assert.ok(error instanceof Error, 'Native validator must reject this fixture');
  assert.deepEqual(errorMetadata(error), metadata);
};
const expectLegacyError = (candidate: SubscriptionCandidate | ImportedCandidate, state: Snapshot, metadata: AssertionErrorMetadata) => {
  let error;
  try { classifyHistoricalAmount(candidate, state, {}); } catch (caught) { error = caught; }
  assert.ok(error instanceof Error, 'Legacy classifier must reject this fixture');
  assert.deepEqual(errorMetadata(error), metadata);
};
const assertionFailure = (message: string): AssertionErrorMetadata => ({
  name: 'AssertionError', message, actual: false, expected: true, operator: '==',
  code: 'ERR_ASSERTION', generatedMessage: false,
});

test('subscription validator accepts repeated billing evidence and reports the legacy date diagnostic', () => {
  const { candidate, snapshot: state } = subscriptionFixture();
  assert.equal(validateSubscriptionEvidence(candidate, state), undefined);
  const invalid = structuredClone(candidate);
  invalid.subscriptionEvidence.previous.date = '2024-03-18';
  expectNativeError(() => validateSubscriptionEvidence(invalid, state), assertionFailure('Subscription billing dates mismatch'));
});

test('subscription validator preserves its bounded correction rule and exact legacy diagnostic', () => {
  const { candidate, snapshot: state } = subscriptionFixture();
  candidate.newAmount = -200000;
  expectNativeError(() => validateSubscriptionEvidence(candidate, state), assertionFailure('Subscription correction exceeds bounds'));
});

test('imported authorization validator accepts source-backed and legacy-provenance evidence', () => {
  const ordinary = importedFixture();
  assert.equal(validateImportedAuthorization(ordinary.candidate, ordinary.snapshot), undefined);
  const legacy = importedFixture({ legacy: true });
  assert.equal(validateImportedAuthorization(legacy.candidate, legacy.snapshot), undefined);
});

test('imported authorization validator preserves source uniqueness and legacy provenance diagnostics', () => {
  const duplicate = importedFixture();
  duplicate.candidate.importedAuthorizationEvidence.orderId = duplicate.candidate.importedAuthorizationEvidence.noticeId;
  expectNativeError(() => validateImportedAuthorization(duplicate.candidate, duplicate.snapshot), assertionFailure('Three distinct Gmail sources required'));

  const legacy = importedFixture({ legacy: true });
  legacy.candidate.oldTransaction.notes = legacy.candidate.oldTransaction.notes.replace('source=ynab-expense-cli', 'source=legacy');
  legacy.snapshot.transactions[0] = structuredClone(legacy.candidate.oldTransaction);
  expectNativeError(() => validateImportedAuthorization(legacy.candidate, legacy.snapshot), assertionFailure('Legacy source provenance missing'));
});

test('legacy classifier oracle: subscription billing date failure metadata', () => {
  const { candidate, snapshot: state } = subscriptionFixture();
  candidate.subscriptionEvidence.previous.date = '2024-03-18';
  expectLegacyError(candidate, state, assertionFailure('Subscription billing dates mismatch'));
});

test('legacy classifier oracle: subscription bounds failure metadata', () => {
  const { candidate, snapshot: state } = subscriptionFixture();
  candidate.newAmount = -200000;
  expectLegacyError(candidate, state, assertionFailure('Subscription correction exceeds bounds'));
});

test('legacy classifier oracle: imported Gmail source uniqueness failure metadata', () => {
  const { candidate, snapshot: state } = importedFixture();
  candidate.importedAuthorizationEvidence.orderId = candidate.importedAuthorizationEvidence.noticeId;
  expectLegacyError(candidate, state, assertionFailure('Three distinct Gmail sources required'));
});

test('legacy classifier oracle: imported goods and service arithmetic failure metadata', () => {
  const { candidate, snapshot: state } = importedFixture();
  candidate.importedAuthorizationEvidence.goodsAmount += 1000;
  expectLegacyError(candidate, state, assertionFailure('Final amount does not match goods and service'));
});

test('legacy classifier oracle: legacy merchant provenance failure metadata', () => {
  const { candidate, snapshot: state } = importedFixture({ legacy: true });
  candidate.oldTransaction.notes = candidate.oldTransaction.notes.replace('source=ynab-expense-cli', 'source=legacy');
  state.transactions[0] = structuredClone(candidate.oldTransaction);
  expectLegacyError(candidate, state, assertionFailure('Legacy source provenance missing'));
});
