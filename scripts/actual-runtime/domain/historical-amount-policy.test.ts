import test from 'node:test';
import assert from 'node:assert/strict';

interface Plan {
  action: string;
  id: string;
  oldAmount: number;
  newAmount: number;
  balanceDelta?: number;
}
type Classifier = (candidate: unknown, snapshot: unknown, ledger: unknown) => Plan;
type LegacyModule = { classifyHistoricalAmount: Classifier };
interface AssertionMetadata {
  name: string;
  message: string;
  actual: unknown;
  expected: unknown;
  operator: string;
  code: string;
  generatedMessage: boolean;
}
const legacy: LegacyModule = await import(new URL('../../actual-historical-amount.mjs', import.meta.url).href);

const old = {
  id: 'target', account: 'a', date: '2024-09-19', amount: -14958400,
  payee: 'merchant', category: 'games', notes: 'GAES 11/12 #cuotas',
  imported_id: null, is_parent: false, is_child: false, parent_id: null,
  transfer_id: null, subtransactions: [], reconciled: false, cleared: true,
  schedule: null,
};
const snapshotFor = (transactions: unknown[] = [structuredClone(old)]) => ({
  accounts: [{ id: 'a', closed: false, offbudget: false }],
  transactions,
  categories: [{ id: 'games' }],
  payees: [{ id: 'merchant', transfer_acct: false, name: 'YouTube Premium' }],
  rules: [], schedules: [], balances: { a: -14958400 },
});
const common = () => ({
  historicalExpenseAmountCorrection: true as const, currency: 'CLP',
  oldTransaction: structuredClone(old), newAmount: -14958300,
  statementId: 'target_statement_123',
  evidence: 'Operator inspected the statement and source evidence for this exact transaction.',
});
const receipt = () => ({ ...common(), receiptId: '18643987b3ef2860' });
const provider = () => {
  const candidate = common() as ReturnType<typeof common> & { providerReceiptId?: string };
  candidate.providerReceiptId = 'provider_receipt_123';
  return candidate;
};
const subscription = () => {
  const target = { ...structuredClone(old), date: '2024-04-17', amount: -176400, notes: 'YouTube Premium', cleared: false };
  const previous = { ...target, id: 'previous', date: '2024-03-17' };
  const candidate = {
    ...common(), oldTransaction: target, newAmount: -179800,
    statementId: 'statement_april_123',
    subscriptionEvidence: { previousStatementId: 'statement_march_123', noticeId: '18ef3af339b55f5a', previous },
    evidence: 'Operator reviewed both bank statements and the subscription service notice.',
  };
  return { candidate, snapshot: snapshotFor([target, previous]) };
};
const statementSeries = () => {
  const target = { ...structuredClone(old), amount: -14958400, notes: 'GAES 11/12 #cuotas' };
  const previous = { ...target, id: 'previous', date: '2024-08-19', notes: 'GAES 10/12 #cuotas' };
  const next = { ...target, id: 'next', date: '2024-10-19', notes: 'GAES 12/12 #cuotas' };
  const candidate = {
    ...common(), oldTransaction: target, statementId: 'target_statement_123',
    statementSeries: { purchaseStatementId: 'purchase_statement_123', number: 11, total: 12, previous, next },
    evidence: 'Operator inspected both distinct statements and the exact installment series.',
  };
  return { candidate, snapshot: snapshotFor([target, previous, next]) };
};
const imported = () => {
  const target = {
    ...structuredClone(old), date: '2026-07-16', amount: -2661600, cleared: false,
    imported_id: 'YNABEXP:26A194F07760AD947694', notes: 'PedidosYa; boleta 31736738; source=legacy',
  };
  const candidate = {
    ...common(), oldTransaction: target, newAmount: -2653400, statementId: 'statement_202607',
    importedAuthorizationEvidence: {
      noticeId: '19f6d527735de0fc', orderId: '19f6d523900fe476', finalReceiptId: '19f6d85763b4aec5',
      receiptNumber: '31736738', goodsAmount: 2528500, serviceAmount: 125000,
    },
    evidence: 'Operator read the notice, order, final goods receipt and bank statement for this transaction.',
  };
  const snapshot = snapshotFor([target]);
  snapshot.payees = [{ id: 'merchant', name: 'PedidosYa', transfer_acct: false }];
  snapshot.balances.a = target.amount;
  return { candidate, snapshot };
};
const metadata = (error: Error) => {
  const value = error as Error & { actual?: unknown; expected?: unknown; operator?: string; code?: string; generatedMessage?: boolean };
  return {
    name: value.name, message: value.message, actual: value.actual, expected: value.expected,
    operator: value.operator, code: value.code, generatedMessage: value.generatedMessage,
  };
};
const assertion = (message: string) => ({
  name: 'AssertionError', message, actual: false, expected: true, operator: '==',
  code: 'ERR_ASSERTION', generatedMessage: false,
});
const strictAssertion = (message: string, actual: unknown, expected: unknown) => ({
  name: 'AssertionError', message: `${message}\n\n${actual} !== ${expected}\n`, actual, expected,
  operator: 'strictEqual', code: 'ERR_ASSERTION', generatedMessage: false,
});
const expectError = (run: () => unknown, expected: AssertionMetadata) => {
  let caught: unknown;
  try { run(); } catch (error) { caught = error; }
  assert.ok(caught instanceof Error);
  assert.deepEqual(metadata(caught), expected);
};

// Pin both public classifiers to the same independently observed legacy expectations.
function registerOracles(label: string, load: () => Promise<Classifier>): void {
test(`${label}: each of the five evidence modes yields its exact plan and omits existing balanceDelta`, async () => {
  const classify = await load();
  const cases = [
    { candidate: receipt(), snapshot: snapshotFor(), key: 'receiptId' },
    { candidate: provider(), snapshot: snapshotFor(), key: 'providerReceiptId' },
    { ...subscription(), key: 'subscriptionEvidence' },
    { ...statementSeries(), key: 'statementSeries' },
    { ...imported(), key: 'importedAuthorizationEvidence' },
  ];
  for (const entry of cases) {
    const before = structuredClone({ candidate: entry.candidate, snapshot: entry.snapshot });
    const plan = classify(entry.candidate, entry.snapshot, {});
    assert.deepEqual(plan, { action: 'correct', id: entry.candidate.oldTransaction.id, oldAmount: entry.candidate.oldTransaction.amount, newAmount: entry.candidate.newAmount, balanceDelta: entry.candidate.newAmount - entry.candidate.oldTransaction.amount });
    assert.deepEqual(Object.keys(entry.candidate).sort(), ['currency', 'evidence', 'historicalExpenseAmountCorrection', 'newAmount', 'oldTransaction', entry.key, 'statementId'].sort());
    assert.deepEqual({ candidate: entry.candidate, snapshot: entry.snapshot }, before);
  }
  const retryCandidate = receipt();
  retryCandidate.oldTransaction.notes = 'Dolby Atmos';
  const retryTransaction = { ...structuredClone(retryCandidate.oldTransaction), amount: retryCandidate.newAmount };
  const retrySnapshot = snapshotFor([retryTransaction]);
  const retryLedger = { historicalExpenseAmountCorrections: { target: { candidate: retryCandidate, backup: '/backup', verifiedAt: '2026-01-01T00:00:00.000Z' } } };
  const existing = classify(retryCandidate, retrySnapshot, retryLedger);
  assert.deepEqual(existing, { action: 'existing', id: 'target', oldAmount: -14958400, newAmount: -14958300 });
  assert.equal(Object.hasOwn(existing, 'balanceDelta'), false);
});

test(`${label}: own evidence flags are exclusive and exact candidate fields are checked first`, async () => {
  const classify = await load();
  const candidate = receipt() as ReturnType<typeof receipt> & { providerReceiptId?: string; extra?: boolean };
  candidate.providerReceiptId = 'provider_receipt_123';
  expectError(() => classify(candidate, snapshotFor(), {}), assertion('Exactly one evidence mode required'));

  const invalid = receipt() as ReturnType<typeof receipt> & { extra?: boolean };
  invalid.extra = true;
  expectError(() => classify(invalid, snapshotFor(), {}), {
    name: 'AssertionError',
    message: "Unexpected candidate fields\n+ actual - expected\n\n  [\n    'currency',\n    'evidence',\n+   'extra',\n    'historicalExpenseAmountCorrection',\n    'newAmount',\n    'oldTransaction',\n    'receiptId',\n    'statementId'\n",
    actual: ['currency', 'evidence', 'extra', 'historicalExpenseAmountCorrection', 'newAmount', 'oldTransaction', 'receiptId', 'statementId'],
    expected: ['currency', 'evidence', 'historicalExpenseAmountCorrection', 'newAmount', 'oldTransaction', 'receiptId', 'statementId'],
    operator: 'deepStrictEqual', code: 'ERR_ASSERTION', generatedMessage: false,
  });

  const inherited = receipt();
  Object.setPrototypeOf(inherited, { subscriptionEvidence: { inherited: true } });
  assert.deepEqual(classify(inherited, snapshotFor(), {}), { action: 'correct', id: 'target', oldAmount: -14958400, newAmount: -14958300, balanceDelta: 100 });
});

test(`${label}: saved-audit identity, ownership, uniqueness, date and flags preserve guard order`, async () => {
  const classify = await load();
  const base = receipt();
  base.oldTransaction.notes = 'Dolby Atmos';
  const state = snapshotFor([structuredClone(base.oldTransaction)]);
  const candidateWithSaved = { ...base, newAmount: -14958300 };
  const conflicting = { ...candidateWithSaved, evidence: 'different evidence but same operation' };
  const audit = { candidate: conflicting, backup: '/backup', verifiedAt: '2026-01-01T00:00:00.000Z' };
  let auditError: unknown;
  try { classify(candidateWithSaved, state, { historicalExpenseAmountCorrections: { target: audit } }); } catch (error) { auditError = error; }
  assert.ok(auditError instanceof Error);
  assert.deepEqual(metadata(auditError), {
    name: 'AssertionError',
    message: "Audit conflict\n+ actual - expected\n\n  {\n    currency: 'CLP',\n+   evidence: 'different evidence but same operation',\n-   evidence: 'Operator inspected the statement and source evidence for this exact transaction.',\n    historicalExpenseAmountCorrection: true,\n    newAmount: -14958300,\n    oldTransaction: {\n      account: 'a',\n      amount: -14958400,\n",
    actual: conflicting,
    expected: candidateWithSaved,
    operator: 'deepStrictEqual', code: 'ERR_ASSERTION', generatedMessage: false,
  });

  const owned = { records: { one: { transactionId: 'target' } } };
  expectError(() => classify(base, state, owned), assertion('Transaction belongs to source ledger'));
  const duplicate = snapshotFor([structuredClone(base.oldTransaction), structuredClone(base.oldTransaction)]);
  expectError(() => classify(base, duplicate, {}), strictAssertion('Transaction is not unique', 2, 1));

  const invalidDate = receipt(); invalidDate.oldTransaction.date = '2024-02-30';
  expectError(() => classify(invalidDate, snapshotFor([structuredClone(invalidDate.oldTransaction)]), {}), assertion('Invalid transaction date'));
  const unsupported = receipt(); unsupported.oldTransaction.reconciled = true;
  expectError(() => classify(unsupported, snapshotFor([structuredClone(unsupported.oldTransaction)]), {}), assertion('Unsupported historical transaction'));

  const saved = { candidate: base, backup: '/backup', verifiedAt: '2026-01-01T00:00:00.000Z' };
  const changed = { ...structuredClone(base.oldTransaction), amount: -14958300 };
  const retryState = snapshotFor([changed]);
  const retry = classify(base, retryState, { historicalExpenseAmountCorrections: { target: saved } });
  assert.deepEqual(retry, { action: 'existing', id: 'target', oldAmount: -14958400, newAmount: -14958300 });
  assert.equal(Object.hasOwn(retry, 'balanceDelta'), false);
});

test(`${label}: statement-series getter receiver, repeated reads and rejection precedence are observable`, async () => {
  const classify = await load();
  const fixture = statementSeries();
  let reads = 0;
  let numberReads = 0;
  const series = fixture.candidate.statementSeries;
  Object.defineProperty(series, 'number', {
    enumerable: true,
    get(this: typeof series) {
      assert.equal(this, series);
      numberReads += 1;
      reads += 1;
      return numberReads === 2 ? 1 : 11;
    },
  });
  Object.defineProperty(series, 'total', { enumerable: true, get(this: typeof series) { assert.equal(this, series); reads += 1; return 12; } });
  expectError(() => classify(fixture.candidate, fixture.snapshot, {}), assertion('Invalid installment number'));
  assert.equal(numberReads, 2);
  assert.equal(reads, 3);

  const stable = statementSeries();
  let stableReads = 0;
  Object.defineProperty(stable.candidate.statementSeries, 'number', { enumerable: true, get() { stableReads += 1; return 11; } });
  Object.defineProperty(stable.candidate.statementSeries, 'total', { enumerable: true, get() { stableReads += 1; return 12; } });
  assert.deepEqual(classify(stable.candidate, stable.snapshot, {}), { action: 'correct', id: 'target', oldAmount: -14958400, newAmount: -14958300, balanceDelta: 100 });
  assert.equal(stableReads, 14);
});

test(`${label}: malformed public input keeps the raw runtime error rather than assertion metadata`, async () => {
  const classify = await load();
  let caught: unknown;
  try { classify(undefined, undefined, undefined); } catch (error) { caught = error; }
  assert.ok(caught instanceof TypeError);
  assert.equal(caught.message, "Cannot convert undefined or null to object");
  assert.equal(Object.hasOwn(caught, 'actual'), false);
});
}

registerOracles('legacy oracle', async () => legacy.classifyHistoricalAmount);
registerOracles('native contract', async () => {
  const native: LegacyModule = await import(new URL('./historical-amount-policy.ts', import.meta.url).href);
  assert.equal(native.classifyHistoricalAmount.length, 3);
  return native.classifyHistoricalAmount;
});
